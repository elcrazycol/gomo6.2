-- 186_aura_trust.sql
--
-- Replaces the legacy garma snapshot formula with two write-time counters:
--
--   Aura (public, users.aura) — activity + quality of received votes.
--     * post base +5, comment base +1
--     * per post: clamp(weighted_up - weighted_down, -10, +20)
--     * per comment: clamp(weighted_up - weighted_down, -5, +10) * 0.6
--     * own votes (incl. auto-upvote) never count
--     * every voter's weight is derived from their hidden TrustScore and the
--       vote-graph anti-farm factor
--
--   TrustScore (hidden, computed on demand from user_trust + vote_pairs) —
--     * Wilson lower bound of received non-self votes
--     * penalties: confirmed reports, "not interested" feedback, content
--       deleted while reported, active sanctions (ban/mute/warn)
--     * account age warm-up (fresh accounts influence others minimally)
--     * vote-graph penalty for mutual upvote rings / concentration
--
-- All counters are maintained O(1) by DB triggers inside the write transaction.
-- `users.aura` is a projection of the append-only `aura_events` journal;
-- `aura_content` / `aura_votes` hold the current clamped state so vote changes
-- and deletes never require scanning or recomputing the whole profile.
--
-- The runtime snapshot sweep (`profiles.StatsSweepLoop`) is removed: profile
-- counters (posts/comments/likes/views) are maintained by the same triggers.

-- ─── 1. Drop the old column/view and add the new ones ────────────────────────

DROP VIEW IF EXISTS profiles;

ALTER TABLE users ADD COLUMN IF NOT EXISTS aura NUMERIC(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE users DROP COLUMN IF EXISTS garma;

CREATE TABLE IF NOT EXISTS user_trust (
    user_id            UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    up_received        INTEGER NOT NULL DEFAULT 0,
    down_received      INTEGER NOT NULL DEFAULT 0,
    up_given_total     INTEGER NOT NULL DEFAULT 0,
    feedback_negative  INTEGER NOT NULL DEFAULT 0,
    confirmed_reports  INTEGER NOT NULL DEFAULT 0,
    deleted_content    INTEGER NOT NULL DEFAULT 0,
    bans               INTEGER NOT NULL DEFAULT 0,
    mutes              INTEGER NOT NULL DEFAULT 0,
    warns              INTEGER NOT NULL DEFAULT 0,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Lifetime non-self upvotes between a voter and an author. Used only for the
-- hidden vote-graph factor (mutual rings / concentration).
CREATE TABLE IF NOT EXISTS vote_pairs (
    voter_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    up_total  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (voter_id, author_id)
);

-- One row per live content item carrying its base kind and current clamped
-- vote contribution. `vote_aura` is the sum of the clamped vote balance.
CREATE TABLE IF NOT EXISTS aura_content (
    source_type TEXT NOT NULL CHECK (source_type IN ('thread', 'wall_post', 'post', 'wall_comment')),
    source_id   UUID NOT NULL,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('post', 'comment')),
    up_weight   NUMERIC(14, 4) NOT NULL DEFAULT 0,
    down_weight NUMERIC(14, 4) NOT NULL DEFAULT 0,
    vote_aura   NUMERIC(14, 2) NOT NULL DEFAULT 0,
    PRIMARY KEY (source_type, source_id)
);
CREATE INDEX IF NOT EXISTS idx_aura_content_user ON aura_content (user_id);

-- Current vote state (including self votes with weight 0) so a vote delete or
-- a content cascade never has to look up a possibly-deleted parent row.
CREATE TABLE IF NOT EXISTS aura_votes (
    source_type TEXT NOT NULL,
    source_id   UUID NOT NULL,
    voter_id    UUID NOT NULL,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    value       SMALLINT NOT NULL CHECK (value IN (-1, 1)),
    weight      NUMERIC(8, 4) NOT NULL DEFAULT 0,
    PRIMARY KEY (source_type, source_id, voter_id)
);
CREATE INDEX IF NOT EXISTS idx_aura_votes_user ON aura_votes (user_id);
CREATE INDEX IF NOT EXISTS idx_aura_votes_source ON aura_votes (source_type, source_id);

-- Append-only aura journal: breakdown and honest daily series come from here.
CREATE TABLE IF NOT EXISTS aura_events (
    id          BIGSERIAL PRIMARY KEY,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('post', 'comment', 'post_votes', 'comment_votes')),
    amount      NUMERIC(14, 2) NOT NULL,
    source_type TEXT,
    source_id   UUID,
    actor_id    UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_aura_events_user_created ON aura_events (user_id, created_at);

-- Reports remember the content author so confirmed-report penalties survive
-- content deletion / report cleanup.
ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS target_author_id UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_content_reports_target_author ON content_reports (target_author_id, status);

-- ─── 2. Pure helpers ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION aura_base(p_kind TEXT)
RETURNS NUMERIC
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_kind = 'post' THEN 5::numeric ELSE 1::numeric END
$$;

-- Weighted vote balance → clamped aura contribution. Keep in sync with
-- internal/aura/aura.go.
CREATE OR REPLACE FUNCTION aura_vote_aura(p_kind TEXT, p_up NUMERIC, p_down NUMERIC)
RETURNS NUMERIC
LANGUAGE sql IMMUTABLE AS $$
  SELECT ROUND(
    CASE WHEN p_kind = 'post'
      THEN GREATEST(-10::numeric, LEAST(20::numeric, COALESCE(p_up, 0) - COALESCE(p_down, 0)))
      ELSE GREATEST(-5::numeric, LEAST(10::numeric, COALESCE(p_up, 0) - COALESCE(p_down, 0))) * 0.6
    END, 2)
$$;

CREATE OR REPLACE FUNCTION aura_apply(
    p_user UUID,
    p_kind TEXT,
    p_delta NUMERIC,
    p_source_type TEXT,
    p_source_id UUID,
    p_actor UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
  IF p_user IS NULL OR p_delta IS NULL OR p_delta = 0 THEN
    RETURN;
  END IF;
  UPDATE users SET aura = aura + p_delta WHERE id = p_user;
  INSERT INTO aura_events (user_id, kind, amount, source_type, source_id, actor_id, created_at)
  VALUES (p_user, p_kind, p_delta, p_source_type, p_source_id, p_actor, NOW());
END;
$$;

-- Hidden TrustScore in [0, 1]. Pure function of the maintained counters.
CREATE OR REPLACE FUNCTION aura_trust_score(p_user UUID)
RETURNS NUMERIC
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_created       TIMESTAMPTZ;
  v_up            INTEGER;
  v_down          INTEGER;
  v_feedback      INTEGER;
  v_reports       INTEGER;
  v_deleted       INTEGER;
  v_bans          INTEGER;
  v_mutes         INTEGER;
  v_warns         INTEGER;
  v_n             NUMERIC;
  v_p             NUMERIC;
  v_z             NUMERIC := 1.96;
  v_wilson        NUMERIC := 0;
  v_raw           NUMERIC;
  v_penalties     NUMERIC;
  v_warmup        NUMERIC;
BEGIN
  IF p_user IS NULL THEN
    RETURN 0;
  END IF;

  SELECT u.created_at,
         COALESCE(ut.up_received, 0), COALESCE(ut.down_received, 0),
         COALESCE(ut.feedback_negative, 0), COALESCE(ut.confirmed_reports, 0),
         COALESCE(ut.deleted_content, 0), COALESCE(ut.bans, 0),
         COALESCE(ut.mutes, 0), COALESCE(ut.warns, 0)
    INTO v_created, v_up, v_down, v_feedback, v_reports,
         v_deleted, v_bans, v_mutes, v_warns
  FROM users u
  LEFT JOIN user_trust ut ON ut.user_id = u.id
  WHERE u.id = p_user;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  v_n := v_up + v_down;
  IF v_n > 0 THEN
    v_p := v_up::numeric / v_n;
    v_wilson := (v_p + v_z * v_z / (2 * v_n)
      - v_z * sqrt((v_p * (1 - v_p) + v_z * v_z / (4 * v_n)) / v_n))
      / (1 + v_z * v_z / v_n);
    v_wilson := GREATEST(0::numeric, LEAST(1::numeric, v_wilson));
  END IF;

  v_raw := 0.1 + 0.9 * v_wilson;
  v_penalties := LEAST(1::numeric,
      0.08 * v_reports
    + 0.02 * LEAST(v_feedback, 10)
    + 0.12 * LEAST(v_deleted, 5)
    + 0.35 * v_bans
    + 0.12 * v_mutes
    + 0.03 * v_warns);
  v_warmup := LEAST(1::numeric,
    GREATEST(0::numeric, EXTRACT(EPOCH FROM (NOW() - v_created)) / 86400.0 / 21.0));

  RETURN ROUND(GREATEST(0::numeric, LEAST(1::numeric, v_raw - v_penalties)) * v_warmup, 4);
END;
$$;

-- Aura weight of one vote from p_voter on p_author's content: voter TrustScore
-- squared into [0.15, 1.0], multiplied by the vote-graph factor.
CREATE OR REPLACE FUNCTION aura_vote_weight(p_voter UUID, p_author UUID)
RETURNS NUMERIC
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_trust        NUMERIC;
  v_base         NUMERIC;
  v_given        INTEGER;
  v_pair_va      INTEGER;
  v_pair_av      INTEGER;
  v_mutual       INTEGER;
  v_share        NUMERIC;
  v_factor_mutual NUMERIC := 1.0;
  v_factor_share  NUMERIC := 1.0;
BEGIN
  IF p_voter IS NULL OR p_author IS NULL OR p_voter = p_author THEN
    RETURN 0;
  END IF;

  v_trust := aura_trust_score(p_voter);
  v_base := 0.15 + 0.85 * v_trust * v_trust;

  SELECT COALESCE(up_given_total, 0) INTO v_given
  FROM user_trust WHERE user_id = p_voter;
  IF NOT FOUND THEN
    v_given := 0;
  END IF;

  SELECT COALESCE((SELECT up_total FROM vote_pairs WHERE voter_id = p_voter AND author_id = p_author), 0),
         COALESCE((SELECT up_total FROM vote_pairs WHERE voter_id = p_author AND author_id = p_voter), 0)
    INTO v_pair_va, v_pair_av;

  v_mutual := LEAST(v_pair_va, v_pair_av);
  IF v_mutual >= 3 THEN
    v_factor_mutual := GREATEST(0.15, 1.0 / (1.0 + 0.35 * (v_mutual - 2)));
  END IF;

  IF v_pair_va >= 5 AND v_given >= 8 THEN
    v_share := v_pair_va::numeric / GREATEST(v_given, 1);
    IF v_share > 0.25 THEN
      v_factor_share := GREATEST(0.15, 1.0 - (v_share - 0.25) * 1.5);
    END IF;
  END IF;

  RETURN ROUND(GREATEST(0.05, LEAST(1.0::numeric,
    v_base * LEAST(v_factor_mutual, v_factor_share))), 4);
END;
$$;

-- Resolve a content item's author and base kind from its polymorphic id.
CREATE OR REPLACE FUNCTION aura_content_author(
    p_source TEXT,
    p_id UUID,
    OUT author UUID,
    OUT kind TEXT
)
LANGUAGE plpgsql STABLE AS $$
BEGIN
  author := NULL;
  kind := NULL;
  IF p_source = 'thread' THEN
    SELECT user_id, 'post'::text INTO author, kind FROM threads WHERE id = p_id;
  ELSIF p_source = 'wall_post' THEN
    SELECT author_id, 'post'::text INTO author, kind FROM profile_wall_posts WHERE id = p_id;
  ELSIF p_source = 'post' THEN
    SELECT user_id, 'comment'::text INTO author, kind FROM posts WHERE id = p_id;
  ELSIF p_source = 'wall_comment' THEN
    SELECT user_id, 'comment'::text INTO author, kind
    FROM profile_wall_post_comments
    WHERE id = p_id AND NOT COALESCE(is_deleted, false);
  END IF;
END;
$$;

-- Reverse every aura contribution of a content item and drop its state rows.
-- Called on hard delete and on wall-comment soft delete.
CREATE OR REPLACE FUNCTION aura_drop_content(p_source TEXT, p_id UUID)
RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
  v_content aura_content%ROWTYPE;
  v_up_all INTEGER;
  v_up_trust INTEGER;
  v_down_trust INTEGER;
BEGIN
  SELECT * INTO v_content
  FROM aura_content
  WHERE source_type = p_source AND source_id = p_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM aura_apply(v_content.user_id, v_content.kind, -aura_base(v_content.kind), p_source, p_id, NULL);
  IF v_content.vote_aura <> 0 THEN
    PERFORM aura_apply(v_content.user_id, v_content.kind || '_votes', -v_content.vote_aura, p_source, p_id, NULL);
  END IF;

  SELECT COUNT(*) FILTER (WHERE value = 1)::int,
         COUNT(*) FILTER (WHERE value = 1 AND weight > 0)::int,
         COUNT(*) FILTER (WHERE value = -1 AND weight > 0)::int
    INTO v_up_all, v_up_trust, v_down_trust
  FROM aura_votes
  WHERE source_type = p_source AND source_id = p_id;

  IF v_up_all > 0 THEN
    UPDATE users
       SET likes_received_count = GREATEST(0, likes_received_count - v_up_all)
     WHERE id = v_content.user_id;
    UPDATE users u
       SET likes_given_count = GREATEST(0, likes_given_count - x.cnt)
      FROM (
        SELECT voter_id, COUNT(*)::int AS cnt
        FROM aura_votes
        WHERE source_type = p_source AND source_id = p_id AND value = 1
        GROUP BY voter_id
      ) x
     WHERE u.id = x.voter_id;
  END IF;

  IF v_up_trust > 0 OR v_down_trust > 0 THEN
    UPDATE user_trust
       SET up_received = GREATEST(0, up_received - v_up_trust),
           down_received = GREATEST(0, down_received - v_down_trust),
           updated_at = NOW()
     WHERE user_id = v_content.user_id;
  END IF;

  DELETE FROM aura_votes WHERE source_type = p_source AND source_id = p_id;
  DELETE FROM aura_content WHERE source_type = p_source AND source_id = p_id;
END;
$$;

-- ─── 3. Content triggers ─────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION trg_aura_content_insert()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_src TEXT;
  v_kind TEXT;
  v_author UUID;
  v_id UUID;
BEGIN
  IF TG_TABLE_NAME = 'threads' THEN
    v_src := 'thread'; v_kind := 'post'; v_author := NEW.user_id; v_id := NEW.id;
  ELSIF TG_TABLE_NAME = 'profile_wall_posts' THEN
    v_src := 'wall_post'; v_kind := 'post'; v_author := NEW.author_id; v_id := NEW.id;
  ELSIF TG_TABLE_NAME = 'posts' THEN
    v_src := 'post'; v_kind := 'comment'; v_author := NEW.user_id; v_id := NEW.id;
  ELSE
    IF COALESCE(NEW.is_deleted, false) THEN
      RETURN NEW;
    END IF;
    v_src := 'wall_comment'; v_kind := 'comment'; v_author := NEW.user_id; v_id := NEW.id;
  END IF;

  IF v_author IS NOT NULL THEN
    IF TG_TABLE_NAME = 'threads' THEN
      UPDATE users SET post_count = post_count + 1, thread_count = thread_count + 1 WHERE id = v_author;
    ELSIF TG_TABLE_NAME = 'profile_wall_posts' THEN
      UPDATE users SET post_count = post_count + 1, wall_post_count = wall_post_count + 1 WHERE id = v_author;
    ELSE
      UPDATE users SET comment_count = comment_count + 1 WHERE id = v_author;
    END IF;

    INSERT INTO aura_content (source_type, source_id, user_id, kind)
    VALUES (v_src, v_id, v_author, v_kind)
    ON CONFLICT (source_type, source_id) DO NOTHING;
    PERFORM aura_apply(v_author, v_kind, aura_base(v_kind), v_src, v_id, NULL);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION trg_aura_content_delete()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_src TEXT;
  v_author UUID;
  v_id UUID;
  v_views INTEGER := 0;
  v_reported BOOLEAN := FALSE;
BEGIN
  IF TG_TABLE_NAME = 'threads' THEN
    v_src := 'thread'; v_author := OLD.user_id; v_id := OLD.id;
  ELSIF TG_TABLE_NAME = 'profile_wall_posts' THEN
    v_src := 'wall_post'; v_author := OLD.author_id; v_id := OLD.id;
    v_views := GREATEST(0, COALESCE(OLD.views_count, 0));
  ELSIF TG_TABLE_NAME = 'posts' THEN
    v_src := 'post'; v_author := OLD.user_id; v_id := OLD.id;
  ELSE
    v_src := 'wall_comment'; v_author := OLD.user_id; v_id := OLD.id;
  END IF;

  IF v_author IS NOT NULL THEN
    IF TG_TABLE_NAME = 'threads' THEN
      UPDATE users
         SET post_count = GREATEST(0, post_count - 1),
             thread_count = GREATEST(0, thread_count - 1)
       WHERE id = v_author;
    ELSIF TG_TABLE_NAME = 'profile_wall_posts' THEN
      UPDATE users
         SET post_count = GREATEST(0, post_count - 1),
             wall_post_count = GREATEST(0, wall_post_count - 1),
             views_received_count = GREATEST(0, views_received_count - v_views)
       WHERE id = v_author;
    ELSE
      UPDATE users SET comment_count = GREATEST(0, comment_count - 1) WHERE id = v_author;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM content_reports r
      WHERE r.target_type = v_src AND r.target_id = v_id AND r.status <> 'rejected'
    ) INTO v_reported;
    IF v_reported THEN
      UPDATE user_trust
         SET deleted_content = deleted_content + 1, updated_at = NOW()
       WHERE user_id = v_author;
    END IF;
  END IF;

  PERFORM aura_drop_content(v_src, v_id);
  RETURN OLD;
END;
$$;

-- Wall comments are soft-deleted by setting is_deleted = true and wiping the
-- author column; reverse their counters/aura at that transition.
CREATE OR REPLACE FUNCTION trg_aura_wall_comment_update()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(OLD.is_deleted, false) AND COALESCE(NEW.is_deleted, false) THEN
    IF OLD.user_id IS NOT NULL THEN
      UPDATE users SET comment_count = GREATEST(0, comment_count - 1) WHERE id = OLD.user_id;
    END IF;
    PERFORM aura_drop_content('wall_comment', OLD.id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_aura_threads_ai ON threads;
DROP TRIGGER IF EXISTS trg_aura_threads_ad ON threads;
CREATE TRIGGER trg_aura_threads_ai AFTER INSERT ON threads
  FOR EACH ROW EXECUTE FUNCTION trg_aura_content_insert();
CREATE TRIGGER trg_aura_threads_ad AFTER DELETE ON threads
  FOR EACH ROW EXECUTE FUNCTION trg_aura_content_delete();

DROP TRIGGER IF EXISTS trg_aura_wall_posts_ai ON profile_wall_posts;
DROP TRIGGER IF EXISTS trg_aura_wall_posts_ad ON profile_wall_posts;
CREATE TRIGGER trg_aura_wall_posts_ai AFTER INSERT ON profile_wall_posts
  FOR EACH ROW EXECUTE FUNCTION trg_aura_content_insert();
CREATE TRIGGER trg_aura_wall_posts_ad AFTER DELETE ON profile_wall_posts
  FOR EACH ROW EXECUTE FUNCTION trg_aura_content_delete();

DROP TRIGGER IF EXISTS trg_aura_posts_ai ON posts;
DROP TRIGGER IF EXISTS trg_aura_posts_ad ON posts;
CREATE TRIGGER trg_aura_posts_ai AFTER INSERT ON posts
  FOR EACH ROW EXECUTE FUNCTION trg_aura_content_insert();
CREATE TRIGGER trg_aura_posts_ad AFTER DELETE ON posts
  FOR EACH ROW EXECUTE FUNCTION trg_aura_content_delete();

DROP TRIGGER IF EXISTS trg_aura_wall_comments_ai ON profile_wall_post_comments;
DROP TRIGGER IF EXISTS trg_aura_wall_comments_au ON profile_wall_post_comments;
DROP TRIGGER IF EXISTS trg_aura_wall_comments_ad ON profile_wall_post_comments;
CREATE TRIGGER trg_aura_wall_comments_ai AFTER INSERT ON profile_wall_post_comments
  FOR EACH ROW EXECUTE FUNCTION trg_aura_content_insert();
CREATE TRIGGER trg_aura_wall_comments_au AFTER UPDATE ON profile_wall_post_comments
  FOR EACH ROW EXECUTE FUNCTION trg_aura_wall_comment_update();
CREATE TRIGGER trg_aura_wall_comments_ad AFTER DELETE ON profile_wall_post_comments
  FOR EACH ROW EXECUTE FUNCTION trg_aura_content_delete();

-- ─── 4. Vote triggers (aura + trust counters + likes counters) ───────────────

CREATE OR REPLACE FUNCTION trg_aura_vote_changed()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_src       TEXT;
  v_cid       UUID;
  v_voter     UUID;
  v_author    UUID;
  v_kind      TEXT;
  v_old       aura_votes%ROWTYPE;
  v_content   aura_content%ROWTYPE;
  v_old_val   SMALLINT;
  v_new_val   SMALLINT;
  v_old_w     NUMERIC;
  v_new_w     NUMERIC;
  v_delta     NUMERIC;
  v_new_aura  NUMERIC;
  v_self      BOOLEAN;
BEGIN
  IF TG_TABLE_NAME = 'thread_votes' THEN
    v_src := 'thread';
    IF TG_OP = 'DELETE' THEN v_cid := OLD.thread_id; v_voter := OLD.user_id;
    ELSE v_cid := NEW.thread_id; v_voter := NEW.user_id; END IF;
  ELSIF TG_TABLE_NAME = 'profile_wall_post_votes' THEN
    v_src := 'wall_post';
    IF TG_OP = 'DELETE' THEN v_cid := OLD.post_id; v_voter := OLD.user_id;
    ELSE v_cid := NEW.post_id; v_voter := NEW.user_id; END IF;
  ELSIF TG_TABLE_NAME = 'post_votes' THEN
    v_src := 'post';
    IF TG_OP = 'DELETE' THEN v_cid := OLD.post_id; v_voter := OLD.user_id;
    ELSE v_cid := NEW.post_id; v_voter := NEW.user_id; END IF;
  ELSE
    v_src := 'wall_comment';
    IF TG_OP = 'DELETE' THEN v_cid := OLD.comment_id; v_voter := OLD.user_id;
    ELSE v_cid := NEW.comment_id; v_voter := NEW.user_id; END IF;
  END IF;

  -- ── INSERT ────────────────────────────────────────────────────────────────
  IF TG_OP = 'INSERT' THEN
    SELECT a.author, a.kind INTO v_author, v_kind
    FROM aura_content_author(v_src, v_cid) a;
    IF v_author IS NULL THEN
      RETURN NEW;
    END IF;

    v_new_val := NEW.value;
    v_self := (v_author = v_voter);
    IF v_self THEN
      v_new_w := 0;
    ELSE
      v_new_w := aura_vote_weight(v_voter, v_author);
    END IF;

    INSERT INTO aura_votes (source_type, source_id, voter_id, user_id, value, weight)
    VALUES (v_src, v_cid, v_voter, v_author, v_new_val, v_new_w)
    ON CONFLICT (source_type, source_id, voter_id) DO UPDATE
      SET value = EXCLUDED.value, weight = EXCLUDED.weight, user_id = EXCLUDED.user_id;

    IF v_new_val = 1 THEN
      UPDATE users SET likes_received_count = likes_received_count + 1 WHERE id = v_author;
      UPDATE users SET likes_given_count = likes_given_count + 1 WHERE id = v_voter;
    END IF;

    IF NOT v_self THEN
      IF v_new_val = 1 THEN
        UPDATE user_trust SET up_received = up_received + 1, updated_at = NOW() WHERE user_id = v_author;
        INSERT INTO vote_pairs (voter_id, author_id, up_total)
        VALUES (v_voter, v_author, 1)
        ON CONFLICT (voter_id, author_id) DO UPDATE
          SET up_total = vote_pairs.up_total + 1;
        UPDATE user_trust SET up_given_total = up_given_total + 1 WHERE user_id = v_voter;
      ELSE
        UPDATE user_trust SET down_received = down_received + 1, updated_at = NOW() WHERE user_id = v_author;
      END IF;

      SELECT * INTO v_content FROM aura_content
      WHERE source_type = v_src AND source_id = v_cid
      FOR UPDATE;
      IF FOUND THEN
        IF v_new_val = 1 THEN
          v_content.up_weight := v_content.up_weight + v_new_w;
        ELSE
          v_content.down_weight := v_content.down_weight + v_new_w;
        END IF;
        v_new_aura := aura_vote_aura(v_content.kind, v_content.up_weight, v_content.down_weight);
        v_delta := v_new_aura - v_content.vote_aura;
        UPDATE aura_content
           SET up_weight = v_content.up_weight,
               down_weight = v_content.down_weight,
               vote_aura = v_new_aura
         WHERE source_type = v_src AND source_id = v_cid;
        PERFORM aura_apply(v_author, v_content.kind || '_votes', v_delta, v_src, v_cid, v_voter);
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- ── UPDATE ────────────────────────────────────────────────────────────────
  IF TG_OP = 'UPDATE' THEN
    SELECT * INTO v_old FROM aura_votes
    WHERE source_type = v_src AND source_id = v_cid AND voter_id = OLD.user_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;

    v_author := v_old.user_id;
    v_old_val := v_old.value;
    v_new_val := NEW.value;
    IF v_old_val = v_new_val THEN
      RETURN NEW;
    END IF;

    IF v_old_val = 1 THEN
      UPDATE users SET likes_received_count = GREATEST(0, likes_received_count - 1) WHERE id = v_author;
      UPDATE users SET likes_given_count = GREATEST(0, likes_given_count - 1) WHERE id = v_voter;
    END IF;
    IF v_new_val = 1 THEN
      UPDATE users SET likes_received_count = likes_received_count + 1 WHERE id = v_author;
      UPDATE users SET likes_given_count = likes_given_count + 1 WHERE id = v_voter;
    END IF;

    v_self := (v_author = v_voter);
    IF v_self THEN
      UPDATE aura_votes SET value = v_new_val, weight = 0
      WHERE source_type = v_src AND source_id = v_cid AND voter_id = v_voter;
      RETURN NEW;
    END IF;

    UPDATE user_trust SET
      up_received = GREATEST(0, up_received
        - CASE WHEN v_old_val = 1 THEN 1 ELSE 0 END
        + CASE WHEN v_new_val = 1 THEN 1 ELSE 0 END),
      down_received = GREATEST(0, down_received
        - CASE WHEN v_old_val = -1 THEN 1 ELSE 0 END
        + CASE WHEN v_new_val = -1 THEN 1 ELSE 0 END),
      updated_at = NOW()
    WHERE user_id = v_author;

    IF v_new_val = 1 THEN
      INSERT INTO vote_pairs (voter_id, author_id, up_total)
      VALUES (v_voter, v_author, 1)
      ON CONFLICT (voter_id, author_id) DO UPDATE
        SET up_total = vote_pairs.up_total + 1;
      UPDATE user_trust SET up_given_total = up_given_total + 1 WHERE user_id = v_voter;
    END IF;

    v_new_w := aura_vote_weight(v_voter, v_author);

    SELECT * INTO v_content FROM aura_content
    WHERE source_type = v_src AND source_id = v_cid
    FOR UPDATE;
    IF FOUND THEN
      IF v_old_val = 1 THEN
        v_content.up_weight := GREATEST(0, v_content.up_weight - v_old.weight);
      ELSE
        v_content.down_weight := GREATEST(0, v_content.down_weight - v_old.weight);
      END IF;
      IF v_new_val = 1 THEN
        v_content.up_weight := v_content.up_weight + v_new_w;
      ELSE
        v_content.down_weight := v_content.down_weight + v_new_w;
      END IF;
      v_new_aura := aura_vote_aura(v_content.kind, v_content.up_weight, v_content.down_weight);
      v_delta := v_new_aura - v_content.vote_aura;
      UPDATE aura_content
         SET up_weight = v_content.up_weight,
             down_weight = v_content.down_weight,
             vote_aura = v_new_aura
       WHERE source_type = v_src AND source_id = v_cid;
      PERFORM aura_apply(v_author, v_content.kind || '_votes', v_delta, v_src, v_cid, v_voter);
    END IF;

    UPDATE aura_votes SET value = v_new_val, weight = v_new_w
    WHERE source_type = v_src AND source_id = v_cid AND voter_id = v_voter;
    RETURN NEW;
  END IF;

  -- ── DELETE ────────────────────────────────────────────────────────────────
  SELECT * INTO v_old FROM aura_votes
  WHERE source_type = v_src AND source_id = v_cid AND voter_id = OLD.user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN OLD;
  END IF;

  v_author := v_old.user_id;
  v_voter := v_old.voter_id;
  v_old_val := v_old.value;
  IF v_old_val = 1 THEN
    UPDATE users SET likes_received_count = GREATEST(0, likes_received_count - 1) WHERE id = v_author;
    UPDATE users SET likes_given_count = GREATEST(0, likes_given_count - 1) WHERE id = v_voter;
  END IF;

  IF v_old.weight > 0 THEN
    UPDATE user_trust SET
      up_received = GREATEST(0, up_received - CASE WHEN v_old_val = 1 THEN 1 ELSE 0 END),
      down_received = GREATEST(0, down_received - CASE WHEN v_old_val = -1 THEN 1 ELSE 0 END),
      updated_at = NOW()
    WHERE user_id = v_author;

    SELECT * INTO v_content FROM aura_content
    WHERE source_type = v_src AND source_id = v_cid
    FOR UPDATE;
    IF FOUND THEN
      IF v_old_val = 1 THEN
        v_content.up_weight := GREATEST(0, v_content.up_weight - v_old.weight);
      ELSE
        v_content.down_weight := GREATEST(0, v_content.down_weight - v_old.weight);
      END IF;
      v_new_aura := aura_vote_aura(v_content.kind, v_content.up_weight, v_content.down_weight);
      v_delta := v_new_aura - v_content.vote_aura;
      UPDATE aura_content
         SET up_weight = v_content.up_weight,
             down_weight = v_content.down_weight,
             vote_aura = v_new_aura
       WHERE source_type = v_src AND source_id = v_cid;
      PERFORM aura_apply(v_author, v_content.kind || '_votes', v_delta, v_src, v_cid, v_voter);
    END IF;
  END IF;

  DELETE FROM aura_votes
  WHERE source_type = v_src AND source_id = v_cid AND voter_id = v_voter;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_aura_thread_votes_ai ON thread_votes;
DROP TRIGGER IF EXISTS trg_aura_thread_votes_au ON thread_votes;
DROP TRIGGER IF EXISTS trg_aura_thread_votes_ad ON thread_votes;
CREATE TRIGGER trg_aura_thread_votes_ai AFTER INSERT ON thread_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();
CREATE TRIGGER trg_aura_thread_votes_au AFTER UPDATE ON thread_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();
CREATE TRIGGER trg_aura_thread_votes_ad AFTER DELETE ON thread_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();

DROP TRIGGER IF EXISTS trg_aura_wall_post_votes_ai ON profile_wall_post_votes;
DROP TRIGGER IF EXISTS trg_aura_wall_post_votes_au ON profile_wall_post_votes;
DROP TRIGGER IF EXISTS trg_aura_wall_post_votes_ad ON profile_wall_post_votes;
CREATE TRIGGER trg_aura_wall_post_votes_ai AFTER INSERT ON profile_wall_post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();
CREATE TRIGGER trg_aura_wall_post_votes_au AFTER UPDATE ON profile_wall_post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();
CREATE TRIGGER trg_aura_wall_post_votes_ad AFTER DELETE ON profile_wall_post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();

DROP TRIGGER IF EXISTS trg_aura_post_votes_ai ON post_votes;
DROP TRIGGER IF EXISTS trg_aura_post_votes_au ON post_votes;
DROP TRIGGER IF EXISTS trg_aura_post_votes_ad ON post_votes;
CREATE TRIGGER trg_aura_post_votes_ai AFTER INSERT ON post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();
CREATE TRIGGER trg_aura_post_votes_au AFTER UPDATE ON post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();
CREATE TRIGGER trg_aura_post_votes_ad AFTER DELETE ON post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();

DROP TRIGGER IF EXISTS trg_aura_wall_comment_votes_ai ON profile_wall_comment_votes;
DROP TRIGGER IF EXISTS trg_aura_wall_comment_votes_au ON profile_wall_comment_votes;
DROP TRIGGER IF EXISTS trg_aura_wall_comment_votes_ad ON profile_wall_comment_votes;
CREATE TRIGGER trg_aura_wall_comment_votes_ai AFTER INSERT ON profile_wall_comment_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();
CREATE TRIGGER trg_aura_wall_comment_votes_au AFTER UPDATE ON profile_wall_comment_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();
CREATE TRIGGER trg_aura_wall_comment_votes_ad AFTER DELETE ON profile_wall_comment_votes
  FOR EACH ROW EXECUTE FUNCTION trg_aura_vote_changed();

-- ─── 5. Profile view counter + trust triggers ────────────────────────────────

CREATE OR REPLACE FUNCTION trg_aura_wall_views()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_author UUID;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT author_id INTO v_author FROM profile_wall_posts WHERE id = NEW.post_id;
    IF v_author IS NOT NULL THEN
      UPDATE users SET views_received_count = views_received_count + 1 WHERE id = v_author;
    END IF;
    RETURN NEW;
  ELSE
    -- When the parent wall post is being deleted the row is already gone;
    -- trg_aura_wall_posts_ad subtracts OLD.views_count in one step instead.
    SELECT author_id INTO v_author FROM profile_wall_posts WHERE id = OLD.post_id;
    IF v_author IS NOT NULL THEN
      UPDATE users SET views_received_count = GREATEST(0, views_received_count - 1) WHERE id = v_author;
    END IF;
    RETURN OLD;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_aura_wall_views_ai ON profile_wall_post_views;
DROP TRIGGER IF EXISTS trg_aura_wall_views_ad ON profile_wall_post_views;
CREATE TRIGGER trg_aura_wall_views_ai AFTER INSERT ON profile_wall_post_views
  FOR EACH ROW EXECUTE FUNCTION trg_aura_wall_views();
CREATE TRIGGER trg_aura_wall_views_ad AFTER DELETE ON profile_wall_post_views
  FOR EACH ROW EXECUTE FUNCTION trg_aura_wall_views();

CREATE OR REPLACE FUNCTION trg_aura_user_created()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO user_trust (user_id) VALUES (NEW.id) ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_aura_users_ai ON users;
CREATE TRIGGER trg_aura_users_ai AFTER INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION trg_aura_user_created();

-- Reports: resolve and persist the target author at insert time.
CREATE OR REPLACE FUNCTION trg_aura_report_author()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.target_author_id IS NULL AND NEW.target_id IS NOT NULL THEN
    IF NEW.target_type = 'thread' THEN
      SELECT user_id INTO NEW.target_author_id FROM threads WHERE id = NEW.target_id;
    ELSIF NEW.target_type = 'wall_post' THEN
      SELECT author_id INTO NEW.target_author_id FROM profile_wall_posts WHERE id = NEW.target_id;
    ELSIF NEW.target_type = 'post' THEN
      SELECT user_id INTO NEW.target_author_id FROM posts WHERE id = NEW.target_id;
    ELSIF NEW.target_type = 'wall_comment' THEN
      SELECT user_id INTO NEW.target_author_id FROM profile_wall_post_comments WHERE id = NEW.target_id;
    ELSIF NEW.target_type = 'user' THEN
      NEW.target_author_id := NEW.target_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION trg_aura_report_status()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_uid UUID;
  v_was BOOLEAN := FALSE;
  v_is BOOLEAN := FALSE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_uid := NEW.target_author_id;
    v_is := NEW.status = 'resolved';
  ELSIF TG_OP = 'DELETE' THEN
    v_uid := OLD.target_author_id;
    v_was := OLD.status = 'resolved';
  ELSE
    IF OLD.target_author_id IS DISTINCT FROM NEW.target_author_id THEN
      IF OLD.status = 'resolved' AND OLD.target_author_id IS NOT NULL THEN
        UPDATE user_trust SET confirmed_reports = GREATEST(0, confirmed_reports - 1), updated_at = NOW()
        WHERE user_id = OLD.target_author_id;
      END IF;
      IF NEW.status = 'resolved' AND NEW.target_author_id IS NOT NULL THEN
        UPDATE user_trust SET confirmed_reports = confirmed_reports + 1, updated_at = NOW()
        WHERE user_id = NEW.target_author_id;
      END IF;
      RETURN NEW;
    END IF;
    v_uid := COALESCE(NEW.target_author_id, OLD.target_author_id);
    v_was := OLD.status = 'resolved';
    v_is := NEW.status = 'resolved';
  END IF;

  IF v_uid IS NOT NULL AND v_was <> v_is THEN
    IF v_is THEN
      UPDATE user_trust SET confirmed_reports = confirmed_reports + 1, updated_at = NOW()
      WHERE user_id = v_uid;
    ELSE
      UPDATE user_trust SET confirmed_reports = GREATEST(0, confirmed_reports - 1), updated_at = NOW()
      WHERE user_id = v_uid;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_aura_reports_target_author ON content_reports;
CREATE TRIGGER trg_aura_reports_target_author BEFORE INSERT ON content_reports
  FOR EACH ROW EXECUTE FUNCTION trg_aura_report_author();
DROP TRIGGER IF EXISTS trg_aura_reports_status ON content_reports;
CREATE TRIGGER trg_aura_reports_status AFTER INSERT OR UPDATE OR DELETE ON content_reports
  FOR EACH ROW EXECUTE FUNCTION trg_aura_report_status();

-- «Не интересно» — soft negative signal against the author.
CREATE OR REPLACE FUNCTION trg_aura_feedback()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.author_id IS NOT NULL THEN
      UPDATE user_trust SET feedback_negative = feedback_negative + 1, updated_at = NOW()
      WHERE user_id = NEW.author_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.author_id IS NOT NULL THEN
      UPDATE user_trust SET feedback_negative = GREATEST(0, feedback_negative - 1), updated_at = NOW()
      WHERE user_id = OLD.author_id;
    END IF;
    RETURN OLD;
  ELSE
    IF OLD.author_id IS DISTINCT FROM NEW.author_id THEN
      IF OLD.author_id IS NOT NULL THEN
        UPDATE user_trust SET feedback_negative = GREATEST(0, feedback_negative - 1), updated_at = NOW()
        WHERE user_id = OLD.author_id;
      END IF;
      IF NEW.author_id IS NOT NULL THEN
        UPDATE user_trust SET feedback_negative = feedback_negative + 1, updated_at = NOW()
        WHERE user_id = NEW.author_id;
      END IF;
    END IF;
    RETURN NEW;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_aura_feed_feedback ON feed_feedback;
CREATE TRIGGER trg_aura_feed_feedback AFTER INSERT OR UPDATE OR DELETE ON feed_feedback
  FOR EACH ROW EXECUTE FUNCTION trg_aura_feedback();

-- Sanctions: non-revoked bans / mutes / warns hard-penalize TrustScore.
CREATE OR REPLACE FUNCTION trg_aura_sanction()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.revoked_at IS NULL THEN
    UPDATE user_trust SET
      bans = GREATEST(0, bans - CASE WHEN OLD.kind = 'ban' THEN 1 ELSE 0 END),
      mutes = GREATEST(0, mutes - CASE WHEN OLD.kind = 'mute' THEN 1 ELSE 0 END),
      warns = GREATEST(0, warns - CASE WHEN OLD.kind = 'warn' THEN 1 ELSE 0 END),
      updated_at = NOW()
    WHERE user_id = OLD.user_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.revoked_at IS NULL THEN
    UPDATE user_trust SET
      bans = bans + CASE WHEN NEW.kind = 'ban' THEN 1 ELSE 0 END,
      mutes = mutes + CASE WHEN NEW.kind = 'mute' THEN 1 ELSE 0 END,
      warns = warns + CASE WHEN NEW.kind = 'warn' THEN 1 ELSE 0 END,
      updated_at = NOW()
    WHERE user_id = NEW.user_id;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_aura_user_sanctions ON user_sanctions;
CREATE TRIGGER trg_aura_user_sanctions AFTER INSERT OR UPDATE OR DELETE ON user_sanctions
  FOR EACH ROW EXECUTE FUNCTION trg_aura_sanction();

-- ─── 6. Backfill state for existing users ────────────────────────────────────

INSERT INTO user_trust (user_id)
SELECT id FROM users
ON CONFLICT (user_id) DO NOTHING;

TRUNCATE aura_content, aura_votes, aura_events, vote_pairs;

UPDATE users SET
  aura = 0,
  post_count = 0,
  thread_count = 0,
  wall_post_count = 0,
  comment_count = 0,
  likes_received_count = 0,
  likes_given_count = 0,
  views_received_count = 0;

-- Existing reports remember their target author.
UPDATE content_reports r
SET target_author_id = x.author_id
FROM (
  SELECT 'thread'::text AS target_type, id AS target_id, user_id AS author_id FROM threads
  UNION ALL SELECT 'wall_post', id, author_id FROM profile_wall_posts
  UNION ALL SELECT 'post', id, user_id FROM posts
  UNION ALL SELECT 'wall_comment', id, user_id FROM profile_wall_post_comments
  UNION ALL SELECT 'user', id, id FROM users
) x
WHERE r.target_author_id IS NULL
  AND r.target_type = x.target_type
  AND r.target_id = x.target_id
  AND x.author_id IS NOT NULL;

-- Content states (live content only; soft-deleted wall comments are excluded).
INSERT INTO aura_content (source_type, source_id, user_id, kind)
SELECT 'thread', id, user_id, 'post' FROM threads WHERE user_id IS NOT NULL
UNION ALL
SELECT 'wall_post', id, author_id, 'post' FROM profile_wall_posts WHERE author_id IS NOT NULL
UNION ALL
SELECT 'post', id, user_id, 'comment' FROM posts WHERE user_id IS NOT NULL
UNION ALL
SELECT 'wall_comment', id, user_id, 'comment'
FROM profile_wall_post_comments
WHERE user_id IS NOT NULL AND NOT COALESCE(is_deleted, false);

-- Profile counters.
UPDATE users u SET
  thread_count = (SELECT COUNT(*)::int FROM threads t WHERE t.user_id = u.id),
  wall_post_count = (SELECT COUNT(*)::int FROM profile_wall_posts w WHERE w.author_id = u.id),
  post_count = (SELECT COUNT(*)::int FROM threads t WHERE t.user_id = u.id)
             + (SELECT COUNT(*)::int FROM profile_wall_posts w WHERE w.author_id = u.id),
  comment_count = (SELECT COUNT(*)::int FROM posts p WHERE p.user_id = u.id)
                + (SELECT COUNT(*)::int FROM profile_wall_post_comments c
                   WHERE c.user_id = u.id AND NOT COALESCE(c.is_deleted, false)),
  views_received_count = (SELECT COUNT(*)::int FROM profile_wall_post_views v
    JOIN profile_wall_posts w ON w.id = v.post_id WHERE w.author_id = u.id);

-- Trust signal counters.
WITH votes AS (
  SELECT v.user_id AS voter, t.user_id AS author, v.value
  FROM thread_votes v JOIN threads t ON t.id = v.thread_id
  UNION ALL
  SELECT v.user_id, w.author_id, v.value
  FROM profile_wall_post_votes v JOIN profile_wall_posts w ON w.id = v.post_id
  UNION ALL
  SELECT v.user_id, p.user_id, v.value
  FROM post_votes v JOIN posts p ON p.id = v.post_id
  UNION ALL
  SELECT v.user_id, c.user_id, v.value
  FROM profile_wall_comment_votes v JOIN profile_wall_post_comments c ON c.id = v.comment_id
  WHERE NOT COALESCE(c.is_deleted, false)
), received AS (
  SELECT author AS uid,
    COUNT(*) FILTER (WHERE voter <> author AND value = 1)::int AS up_rec,
    COUNT(*) FILTER (WHERE voter <> author AND value = -1)::int AS down_rec
  FROM votes WHERE author IS NOT NULL GROUP BY author
), given AS (
  SELECT voter AS uid,
    COUNT(*) FILTER (WHERE voter <> author AND value = 1)::int AS up_given
  FROM votes WHERE author IS NOT NULL GROUP BY voter
)
UPDATE user_trust ut SET
  up_received = COALESCE(rc.up_rec, 0),
  down_received = COALESCE(rc.down_rec, 0),
  up_given_total = COALESCE(gv.up_given, 0),
  feedback_negative = (SELECT COUNT(*)::int FROM feed_feedback f WHERE f.author_id = ut.user_id),
  confirmed_reports = (SELECT COUNT(*)::int FROM content_reports r
    WHERE r.target_author_id = ut.user_id AND r.status = 'resolved'),
  deleted_content = 0,
  bans = (SELECT COUNT(*)::int FROM user_sanctions s
    WHERE s.user_id = ut.user_id AND s.kind = 'ban' AND s.revoked_at IS NULL),
  mutes = (SELECT COUNT(*)::int FROM user_sanctions s
    WHERE s.user_id = ut.user_id AND s.kind = 'mute' AND s.revoked_at IS NULL),
  warns = (SELECT COUNT(*)::int FROM user_sanctions s
    WHERE s.user_id = ut.user_id AND s.kind = 'warn' AND s.revoked_at IS NULL)
FROM (SELECT id AS uid FROM users) allu
LEFT JOIN received rc ON rc.uid = allu.uid
LEFT JOIN given gv ON gv.uid = allu.uid
WHERE ut.user_id = allu.uid;

-- Lifetime vote pairs (non-self upvotes only).
WITH upvotes AS (
  SELECT v.user_id AS voter, t.user_id AS author
  FROM thread_votes v JOIN threads t ON t.id = v.thread_id
  WHERE v.value = 1 AND t.user_id IS NOT NULL AND v.user_id <> t.user_id
  UNION ALL
  SELECT v.user_id, w.author_id
  FROM profile_wall_post_votes v JOIN profile_wall_posts w ON w.id = v.post_id
  WHERE v.value = 1 AND w.author_id IS NOT NULL AND v.user_id <> w.author_id
  UNION ALL
  SELECT v.user_id, p.user_id
  FROM post_votes v JOIN posts p ON p.id = v.post_id
  WHERE v.value = 1 AND p.user_id IS NOT NULL AND v.user_id <> p.user_id
  UNION ALL
  SELECT v.user_id, c.user_id
  FROM profile_wall_comment_votes v JOIN profile_wall_post_comments c ON c.id = v.comment_id
  WHERE v.value = 1 AND c.user_id IS NOT NULL AND v.user_id <> c.user_id
    AND NOT COALESCE(c.is_deleted, false)
)
INSERT INTO vote_pairs (voter_id, author_id, up_total)
SELECT voter, author, COUNT(*)::int FROM upvotes GROUP BY voter, author
ON CONFLICT (voter_id, author_id) DO NOTHING;

-- Current vote states with the voter's trust/graph weight (self votes = 0).
WITH votes AS (
  SELECT 'thread'::text AS source_type, v.thread_id AS source_id,
         v.user_id AS voter, t.user_id AS author, v.value
  FROM thread_votes v JOIN threads t ON t.id = v.thread_id
  UNION ALL
  SELECT 'wall_post', v.post_id, v.user_id, w.author_id, v.value
  FROM profile_wall_post_votes v JOIN profile_wall_posts w ON w.id = v.post_id
  UNION ALL
  SELECT 'post', v.post_id, v.user_id, p.user_id, v.value
  FROM post_votes v JOIN posts p ON p.id = v.post_id
  UNION ALL
  SELECT 'wall_comment', v.comment_id, v.user_id, c.user_id, v.value
  FROM profile_wall_comment_votes v JOIN profile_wall_post_comments c ON c.id = v.comment_id
  WHERE NOT COALESCE(c.is_deleted, false)
)
INSERT INTO aura_votes (source_type, source_id, voter_id, user_id, value, weight)
SELECT source_type, source_id, voter, author, value,
       CASE WHEN voter = author THEN 0 ELSE aura_vote_weight(voter, author) END
FROM votes
WHERE author IS NOT NULL
ON CONFLICT (source_type, source_id, voter_id) DO NOTHING;

UPDATE aura_content c SET
  up_weight = COALESCE(a.up_w, 0),
  down_weight = COALESCE(a.down_w, 0),
  vote_aura = aura_vote_aura(c.kind, COALESCE(a.up_w, 0), COALESCE(a.down_w, 0))
FROM (
  SELECT source_type, source_id,
         COALESCE(SUM(weight) FILTER (WHERE value = 1), 0) AS up_w,
         COALESCE(SUM(weight) FILTER (WHERE value = -1), 0) AS down_w
  FROM aura_votes
  GROUP BY source_type, source_id
) a
WHERE c.source_type = a.source_type AND c.source_id = a.source_id;

UPDATE users u SET
  likes_received_count = COALESCE((SELECT COUNT(*)::int FROM aura_votes av
    WHERE av.user_id = u.id AND av.value = 1), 0),
  likes_given_count = COALESCE((SELECT COUNT(*)::int FROM aura_votes av
    WHERE av.voter_id = u.id AND av.value = 1), 0);

-- Journal: base contributions dated at content creation; current clamped vote
-- contribution dated at creation as the migration baseline.
WITH content_dates AS (
  SELECT 'thread'::text AS source_type, id AS source_id, created_at FROM threads
  UNION ALL SELECT 'wall_post', id, created_at FROM profile_wall_posts
  UNION ALL SELECT 'post', id, created_at FROM posts
  UNION ALL SELECT 'wall_comment', id, created_at FROM profile_wall_post_comments
)
INSERT INTO aura_events (user_id, kind, amount, source_type, source_id, actor_id, created_at)
SELECT c.user_id, c.kind, aura_base(c.kind), c.source_type, c.source_id, NULL,
       COALESCE(d.created_at, NOW())
FROM aura_content c
LEFT JOIN content_dates d ON d.source_type = c.source_type AND d.source_id = c.source_id;

WITH content_dates AS (
  SELECT 'thread'::text AS source_type, id AS source_id, created_at FROM threads
  UNION ALL SELECT 'wall_post', id, created_at FROM profile_wall_posts
  UNION ALL SELECT 'post', id, created_at FROM posts
  UNION ALL SELECT 'wall_comment', id, created_at FROM profile_wall_post_comments
)
INSERT INTO aura_events (user_id, kind, amount, source_type, source_id, actor_id, created_at)
SELECT c.user_id, c.kind || '_votes', c.vote_aura, c.source_type, c.source_id, NULL,
       COALESCE(d.created_at, NOW())
FROM aura_content c
LEFT JOIN content_dates d ON d.source_type = c.source_type AND d.source_id = c.source_id
WHERE c.vote_aura <> 0;

UPDATE users u SET aura = COALESCE(
  (SELECT SUM(e.amount) FROM aura_events e WHERE e.user_id = u.id), 0);

-- ─── 7. Recreate profiles view with aura + migrate privacy metric key ────────

DROP VIEW IF EXISTS profiles;
CREATE OR REPLACE VIEW profiles AS
SELECT
    id, username, display_name, email, password_hash, domain,
    avatar_url, bio, bio_json, aura, post_count, thread_count,
    wall_post_count, comment_count, likes_received_count, likes_given_count,
    drops, wallet_address,
    is_remote, is_anonymous, is_online, last_seen_at, account_number,
    search_vector,
    nickname_emoji_id,
    public_id,
    created_at, updated_at
FROM users;

GRANT SELECT, INSERT, UPDATE, DELETE ON profiles TO gomo6;

UPDATE privacy_settings
SET visibility = jsonb_set(
  visibility,
  '{stats_metrics}',
  ((visibility -> 'stats_metrics') - 'garma')
    || jsonb_build_object('aura', visibility -> 'stats_metrics' -> 'garma')
)
WHERE (visibility -> 'stats_metrics') ? 'garma';

UPDATE privacy_settings
SET stats_visibility = (stats_visibility - 'garma')
  || jsonb_build_object('aura', stats_visibility -> 'garma')
WHERE stats_visibility ? 'garma';
