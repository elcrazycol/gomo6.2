-- 171_votes_and_reactions.sql
--
-- Up/down votes for threads and profile wall posts, and reactions moved to the
-- post detail page.
--
-- What changes:
--   * thread_likes            -> thread_reactions
--   * profile_wall_post_likes -> profile_wall_post_reactions
--     (both already store reaction_emoji + custom_emoji_id; keeping one row per
--      user/content, as before)
--   * new thread_votes / profile_wall_post_votes: one exclusive +1/-1 vote per
--     user/content, maintained atomically through AFTER triggers on the counter
--     columns added to threads / profile_wall_posts
--   * existing plain heart reactions (❤️ / ❤ without a custom emoji) become
--     upvotes and are removed from the reaction tables; every other reaction
--     survives as a reaction on the post detail page
--   * get_user_feed() now also returns vote_score and my_vote, and ranks
--     interest tags / liked authors from upvotes instead of likes

-- ─── 1. Reaction tables get their real name ─────────────────────────────────

ALTER TABLE thread_likes RENAME TO thread_reactions;
ALTER TABLE profile_wall_post_likes RENAME TO profile_wall_post_reactions;

-- ─── 2. Vote tables ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS thread_votes (
    thread_id  UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    value      SMALLINT NOT NULL CHECK (value IN (-1, 1)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (thread_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_thread_votes_user_created
    ON thread_votes (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS profile_wall_post_votes (
    post_id    UUID NOT NULL REFERENCES profile_wall_posts(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    value      SMALLINT NOT NULL CHECK (value IN (-1, 1)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_profile_wall_post_votes_user_created
    ON profile_wall_post_votes (user_id, created_at DESC);

-- ─── 3. Heart reactions become upvotes ──────────────────────────────────────

INSERT INTO thread_votes (thread_id, user_id, value, created_at, updated_at)
SELECT thread_id, user_id, 1, created_at, created_at
FROM thread_reactions
WHERE custom_emoji_id IS NULL AND reaction_emoji IN ('❤️', '❤')
ON CONFLICT (thread_id, user_id) DO NOTHING;

DELETE FROM thread_reactions
WHERE custom_emoji_id IS NULL AND reaction_emoji IN ('❤️', '❤');

INSERT INTO profile_wall_post_votes (post_id, user_id, value, created_at, updated_at)
SELECT post_id, user_id, 1, created_at, created_at
FROM profile_wall_post_reactions
WHERE custom_emoji_id IS NULL AND reaction_emoji IN ('❤️', '❤')
ON CONFLICT (post_id, user_id) DO NOTHING;

DELETE FROM profile_wall_post_reactions
WHERE custom_emoji_id IS NULL AND reaction_emoji IN ('❤️', '❤');

-- ─── 4. Counter columns + triggers ──────────────────────────────────────────

ALTER TABLE threads ADD COLUMN IF NOT EXISTS upvotes_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE threads ADD COLUMN IF NOT EXISTS downvotes_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE profile_wall_posts ADD COLUMN IF NOT EXISTS upvotes_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE profile_wall_posts ADD COLUMN IF NOT EXISTS downvotes_count INTEGER NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION trg_thread_votes_changed()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE threads
       SET upvotes_count = upvotes_count + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END,
           downvotes_count = downvotes_count + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END
     WHERE id = NEW.thread_id;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.thread_id <> NEW.thread_id THEN
      UPDATE threads
         SET upvotes_count = GREATEST(0, upvotes_count - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END),
             downvotes_count = GREATEST(0, downvotes_count - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END)
       WHERE id = OLD.thread_id;
      UPDATE threads
         SET upvotes_count = upvotes_count + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END,
             downvotes_count = downvotes_count + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END
       WHERE id = NEW.thread_id;
    ELSE
      UPDATE threads
         SET upvotes_count = GREATEST(0, upvotes_count
               - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END
               + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END),
             downvotes_count = GREATEST(0, downvotes_count
               - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END
               + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END)
       WHERE id = NEW.thread_id;
    END IF;
    RETURN NEW;
  ELSE
    UPDATE threads
       SET upvotes_count = GREATEST(0, upvotes_count - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END),
           downvotes_count = GREATEST(0, downvotes_count - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END)
     WHERE id = OLD.thread_id;
    RETURN OLD;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_thread_votes_ai ON thread_votes;
DROP TRIGGER IF EXISTS trg_thread_votes_au ON thread_votes;
DROP TRIGGER IF EXISTS trg_thread_votes_ad ON thread_votes;
CREATE TRIGGER trg_thread_votes_ai AFTER INSERT ON thread_votes
  FOR EACH ROW EXECUTE FUNCTION trg_thread_votes_changed();
CREATE TRIGGER trg_thread_votes_au AFTER UPDATE ON thread_votes
  FOR EACH ROW EXECUTE FUNCTION trg_thread_votes_changed();
CREATE TRIGGER trg_thread_votes_ad AFTER DELETE ON thread_votes
  FOR EACH ROW EXECUTE FUNCTION trg_thread_votes_changed();

CREATE OR REPLACE FUNCTION trg_wall_post_votes_changed()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE profile_wall_posts
       SET upvotes_count = upvotes_count + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END,
           downvotes_count = downvotes_count + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END
     WHERE id = NEW.post_id;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.post_id <> NEW.post_id THEN
      UPDATE profile_wall_posts
         SET upvotes_count = GREATEST(0, upvotes_count - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END),
             downvotes_count = GREATEST(0, downvotes_count - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END)
       WHERE id = OLD.post_id;
      UPDATE profile_wall_posts
         SET upvotes_count = upvotes_count + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END,
             downvotes_count = downvotes_count + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END
       WHERE id = NEW.post_id;
    ELSE
      UPDATE profile_wall_posts
         SET upvotes_count = GREATEST(0, upvotes_count
               - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END
               + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END),
             downvotes_count = GREATEST(0, downvotes_count
               - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END
               + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END)
       WHERE id = NEW.post_id;
    END IF;
    RETURN NEW;
  ELSE
    UPDATE profile_wall_posts
       SET upvotes_count = GREATEST(0, upvotes_count - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END),
           downvotes_count = GREATEST(0, downvotes_count - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END)
     WHERE id = OLD.post_id;
    RETURN OLD;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_wall_post_votes_ai ON profile_wall_post_votes;
DROP TRIGGER IF EXISTS trg_wall_post_votes_au ON profile_wall_post_votes;
DROP TRIGGER IF EXISTS trg_wall_post_votes_ad ON profile_wall_post_votes;
CREATE TRIGGER trg_wall_post_votes_ai AFTER INSERT ON profile_wall_post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_wall_post_votes_changed();
CREATE TRIGGER trg_wall_post_votes_au AFTER UPDATE ON profile_wall_post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_wall_post_votes_changed();
CREATE TRIGGER trg_wall_post_votes_ad AFTER DELETE ON profile_wall_post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_wall_post_votes_changed();

-- Feed engagement counts reactions and upvotes; downvotes never boost ranking.
CREATE OR REPLACE FUNCTION trg_threads_refresh_base_score()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.base_score := feed_base_score(
    NEW.created_at,
    COALESCE(NEW.likes_count, 0) + COALESCE(NEW.upvotes_count, 0),
    COALESCE(NEW.post_count, 0),
    0, 0);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_threads_base_score ON threads;
CREATE TRIGGER trg_threads_base_score
  BEFORE INSERT OR UPDATE ON threads
  FOR EACH ROW EXECUTE FUNCTION trg_threads_refresh_base_score();

CREATE OR REPLACE FUNCTION trg_wall_posts_refresh_base_score()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.base_score := feed_base_score(
    NEW.created_at,
    COALESCE(NEW.likes_count, 0) + COALESCE(NEW.upvotes_count, 0),
    COALESCE(NEW.comments_count, 0),
    COALESCE(NEW.reposts_count, 0),
    COALESCE(NEW.views_count, 0));
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_wall_posts_base_score ON profile_wall_posts;
CREATE TRIGGER trg_wall_posts_base_score
  BEFORE INSERT OR UPDATE ON profile_wall_posts
  FOR EACH ROW EXECUTE FUNCTION trg_wall_posts_refresh_base_score();

-- Reconcile counters exactly after the data move (also refreshes base_score
-- through the BEFORE UPDATE triggers above).
UPDATE threads t SET
  likes_count = (SELECT COUNT(*)::int FROM thread_reactions r WHERE r.thread_id = t.id),
  upvotes_count = (SELECT COUNT(*)::int FROM thread_votes v WHERE v.thread_id = t.id AND v.value = 1),
  downvotes_count = (SELECT COUNT(*)::int FROM thread_votes v WHERE v.thread_id = t.id AND v.value = -1);

UPDATE profile_wall_posts p SET
  likes_count = (SELECT COUNT(*)::int FROM profile_wall_post_reactions r WHERE r.post_id = p.id),
  upvotes_count = (SELECT COUNT(*)::int FROM profile_wall_post_votes v WHERE v.post_id = p.id AND v.value = 1),
  downvotes_count = (SELECT COUNT(*)::int FROM profile_wall_post_votes v WHERE v.post_id = p.id AND v.value = -1);

-- ─── 5. Rebuild get_user_feed with vote_score + my_vote ─────────────────────

DROP FUNCTION IF EXISTS get_user_feed(UUID, INT, TIMESTAMPTZ, DOUBLE PRECISION, UUID);

CREATE FUNCTION get_user_feed(
  user_uuid UUID DEFAULT NULL,
  limit_count INT DEFAULT 20,
  since_ts TIMESTAMPTZ DEFAULT NULL,
  before_sort DOUBLE PRECISION DEFAULT NULL,
  before_id UUID DEFAULT NULL
)
RETURNS TABLE (
  item_type TEXT,
  item_id UUID,
  score DOUBLE PRECISION,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  title TEXT,
  content TEXT,
  content_json JSONB,
  image_url TEXT,
  image_urls JSONB,
  attachments JSONB,
  tags JSONB,
  post_count INTEGER,
  author_id UUID,
  author_username TEXT,
  author_display_name TEXT,
  author_nickname_emoji_id UUID,
  author_is_anonymous BOOLEAN,
  author_avatar_url TEXT,
  board_id UUID,
  board_slug TEXT,
  board_name TEXT,
  board_is_gomosub BOOLEAN,
  section_id UUID,
  section_slug TEXT,
  section_name TEXT,
  section_icon TEXT,
  subsection_id UUID,
  subsection_slug TEXT,
  subsection_name TEXT,
  wall_user_id UUID,
  likes_count BIGINT,
  comments_count BIGINT,
  reposts_count BIGINT,
  liked_by_viewer BOOLEAN,
  views_count BIGINT,
  public_id BIGINT,
  user_public_id BIGINT,
  author_public_id BIGINT,
  vote_score BIGINT,
  my_vote SMALLINT
)
LANGUAGE sql
STABLE
AS $$
  WITH
  -- Recent interest tags of the viewer (bounded: last 100 upvoted threads).
  -- Empty for guests ($1 IS NULL short-circuits the scans).
  interest_tags AS (
    SELECT DISTINCT kv.value AS tag
    FROM (
      SELECT t_engaged.tags FROM thread_votes tv_engaged
        JOIN threads t_engaged ON t_engaged.id = tv_engaged.thread_id
        WHERE tv_engaged.user_id = user_uuid AND tv_engaged.value = 1 AND user_uuid IS NOT NULL
        ORDER BY tv_engaged.created_at DESC LIMIT 100
    ) engaged
    CROSS JOIN LATERAL (
      SELECT kv.key, kv.value
      FROM jsonb_each_text(
        CASE WHEN jsonb_typeof(engaged.tags) = 'object' THEN engaged.tags ELSE '{}'::jsonb END
      ) kv
    ) kv
    WHERE kv.value IS NOT NULL AND kv.value <> ''
  ),
  interest_gsub_tags AS (
    SELECT DISTINCT elem.tag AS tag
    FROM gomosub_memberships gm_tags
    JOIN boards b_tags ON b_tags.id = gm_tags.board_id
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(b_tags.gomosub_tags) = 'array' THEN b_tags.gomosub_tags ELSE '[]'::jsonb END
    ) elem(tag)
    WHERE gm_tags.user_id = user_uuid AND user_uuid IS NOT NULL
  ),
  friend_ids AS (
    SELECT CASE WHEN f.user1_id = user_uuid THEN f.user2_id ELSE f.user1_id END AS fid
    FROM friendships f
    WHERE (f.user1_id = user_uuid OR f.user2_id = user_uuid) AND user_uuid IS NOT NULL
  ),
  liked_author_ids AS (
    SELECT t_auth.user_id AS aid
    FROM thread_votes v_auth JOIN threads t_auth ON t_auth.id = v_auth.thread_id
    WHERE v_auth.user_id = user_uuid AND v_auth.value = 1 AND user_uuid IS NOT NULL AND t_auth.user_id IS NOT NULL
    UNION
    SELECT p_auth.author_id AS aid
    FROM profile_wall_post_votes v_wall JOIN profile_wall_posts p_auth ON p_auth.id = v_wall.post_id
    WHERE v_wall.user_id = user_uuid AND v_wall.value = 1 AND user_uuid IS NOT NULL AND p_auth.author_id IS NOT NULL
  ),
  member_board_ids AS (
    SELECT gm_board.board_id AS bid
    FROM gomosub_memberships gm_board
    WHERE gm_board.user_id = user_uuid AND user_uuid IS NOT NULL
  ),
  shared_gsub_author_ids AS (
    SELECT DISTINCT gm2.user_id AS aid
    FROM gomosub_memberships gm1
    JOIN gomosub_memberships gm2 ON gm2.board_id = gm1.board_id AND gm2.user_id <> user_uuid
    WHERE gm1.user_id = user_uuid AND user_uuid IS NOT NULL
  ),
  -- ── Phase A: bounded candidate pools (narrow columns, index-ordered) ───────
  candidates AS (
    -- Global hot/recent threads.
    (SELECT 'thread'::TEXT AS item_type, t.id AS item_id,
       t.user_id AS author_id, NULL::UUID AS wall_user_id,
       t.created_at, t.base_score
     FROM threads t
     LEFT JOIN boards b ON b.id = t.board_id
     WHERE t.channel_id IS NULL
       AND NOT COALESCE(b.is_rules_board, FALSE)
       AND (t.board_id IS NULL
            OR COALESCE(b.visibility, 'public') <> 'private'
            OR b.owner_id = user_uuid
            OR (user_uuid IS NOT NULL AND EXISTS (SELECT 1 FROM gomosub_memberships gm WHERE gm.board_id = t.board_id AND gm.user_id = user_uuid)))
       AND (since_ts IS NULL OR t.created_at > since_ts)
       AND (before_sort IS NULL OR t.base_score + 14400.0 >= before_sort)
     ORDER BY t.base_score DESC, t.id DESC
     LIMIT 250)
    UNION
    -- Global hot/recent wall posts.
    (SELECT 'wall_post'::TEXT, p.id, p.author_id, p.user_id, p.created_at, p.base_score
     FROM profile_wall_posts p
     LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
     WHERE (p.user_id = user_uuid
            OR (NOT COALESCE(ps.private_profile, FALSE) AND NOT COALESCE(ps.private_hide_wall, FALSE))
            OR (user_uuid IS NOT NULL AND EXISTS (SELECT 1 FROM friendships f
                       WHERE (f.user1_id = p.user_id AND f.user2_id = user_uuid)
                          OR (f.user1_id = user_uuid AND f.user2_id = p.user_id))))
       AND (since_ts IS NULL OR p.created_at > since_ts)
       AND (before_sort IS NULL OR p.base_score + 14400.0 >= before_sort)
     ORDER BY p.base_score DESC, p.id DESC
     LIMIT 250)
    UNION
    -- Personal pool: threads by friends / liked authors / joined boards.
    (SELECT 'thread'::TEXT, t.id, t.user_id, NULL::UUID, t.created_at, t.base_score
     FROM threads t
     LEFT JOIN boards b ON b.id = t.board_id
     WHERE user_uuid IS NOT NULL
       AND t.channel_id IS NULL
       AND NOT COALESCE(b.is_rules_board, FALSE)
       AND ((t.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM friend_ids f WHERE f.fid = t.user_id))
            OR (t.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM liked_author_ids la WHERE la.aid = t.user_id))
            OR EXISTS (SELECT 1 FROM member_board_ids mb WHERE mb.bid = t.board_id))
       AND (t.board_id IS NULL
            OR COALESCE(b.visibility, 'public') <> 'private'
            OR b.owner_id = user_uuid
            OR EXISTS (SELECT 1 FROM gomosub_memberships gm WHERE gm.board_id = t.board_id AND gm.user_id = user_uuid))
       AND (since_ts IS NULL OR t.created_at > since_ts)
       AND (before_sort IS NULL OR t.base_score + 14400.0 >= before_sort)
     ORDER BY t.base_score DESC, t.id DESC
     LIMIT 100)
    UNION
    -- Personal pool: wall posts by friends / liked authors.
    (SELECT 'wall_post'::TEXT, p.id, p.author_id, p.user_id, p.created_at, p.base_score
     FROM profile_wall_posts p
     LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
     WHERE user_uuid IS NOT NULL
       AND ((p.author_id IS NOT NULL AND EXISTS (SELECT 1 FROM friend_ids f WHERE f.fid = p.author_id))
            OR (p.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM friend_ids f WHERE f.fid = p.user_id))
            OR (p.author_id IS NOT NULL AND EXISTS (SELECT 1 FROM liked_author_ids la WHERE la.aid = p.author_id)))
       AND (p.user_id = user_uuid
            OR (NOT COALESCE(ps.private_profile, FALSE) AND NOT COALESCE(ps.private_hide_wall, FALSE))
            OR EXISTS (SELECT 1 FROM friendships f
                       WHERE (f.user1_id = p.user_id AND f.user2_id = user_uuid)
                          OR (f.user1_id = user_uuid AND f.user2_id = p.user_id)))
       AND (since_ts IS NULL OR p.created_at > since_ts)
       AND (before_sort IS NULL OR p.base_score + 14400.0 >= before_sort)
     ORDER BY p.base_score DESC, p.id DESC
     LIMIT 100)
  ),
  -- Set-based tag-hit counts for the bounded candidate set: one hash join
  -- over all candidates instead of a correlated COUNT subquery per row (the
  -- per-row form re-evaluated the interest CTEs for every candidate and
  -- dominated auth-feed time at scale).
  thread_tag_hits AS (
    SELECT c.item_id AS item_id, COUNT(*)::DOUBLE PRECISION AS hits
    FROM candidates c
    JOIN threads t_tag ON t_tag.id = c.item_id
    CROSS JOIN LATERAL jsonb_each_text(
      CASE WHEN jsonb_typeof(t_tag.tags) = 'object' THEN t_tag.tags ELSE '{}'::jsonb END) kv_tags
    WHERE c.item_type = 'thread'
      AND (kv_tags.value IN (SELECT it.tag FROM interest_tags it)
           OR kv_tags.value IN (SELECT ig.tag FROM interest_gsub_tags ig))
    GROUP BY c.item_id
  ),
  -- ── Phase B: personal ranking + diversity on the bounded set ───────────────
  boosted AS (
    SELECT c.item_type, c.item_id, c.author_id, c.wall_user_id, c.created_at, c.base_score,
      (CASE WHEN user_uuid IS NOT NULL AND c.author_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM friend_ids f WHERE f.fid = c.author_id) THEN 7200.0
            WHEN user_uuid IS NOT NULL AND c.wall_user_id IS NOT NULL AND c.item_type = 'wall_post'
              AND EXISTS (SELECT 1 FROM friend_ids f WHERE f.fid = c.wall_user_id) THEN 7200.0
            ELSE 0.0 END
       + CASE WHEN user_uuid IS NOT NULL AND c.author_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM liked_author_ids la WHERE la.aid = c.author_id) THEN 3600.0 ELSE 0.0 END
       + CASE WHEN user_uuid IS NOT NULL AND c.author_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM shared_gsub_author_ids sa WHERE sa.aid = c.author_id) THEN 1800.0 ELSE 0.0 END
       + LEAST(3600.0, COALESCE(th.hits * 900.0, 0.0))) AS personal_boost
    FROM candidates c
    LEFT JOIN thread_tag_hits th ON th.item_id = c.item_id
  ),
  -- NOTE: base_score already contains the engagement part
  -- (epoch(created_at) + engagement), so the final score re-anchors on the
  -- epoch and adds the capped total exactly once:
  --   score = epoch + LEAST(14400, personal + engagement).
  ranked AS (
    SELECT b.*,
      EXTRACT(EPOCH FROM b.created_at) + LEAST(14400.0,
        b.personal_boost + (b.base_score - EXTRACT(EPOCH FROM b.created_at))) AS score,
      ROW_NUMBER() OVER (
        PARTITION BY COALESCE(b.author_id, b.item_id)
        ORDER BY EXTRACT(EPOCH FROM b.created_at) + LEAST(14400.0,
          b.personal_boost + (b.base_score - EXTRACT(EPOCH FROM b.created_at))) DESC
      ) AS author_rn
    FROM boosted b
  ),
  winners AS (
    SELECT r.item_type, r.item_id, r.score
    FROM ranked r
    WHERE r.author_rn <= 5
      AND (before_sort IS NULL
           OR r.score < before_sort
           OR (r.score = before_sort AND r.item_id < before_id))
    ORDER BY r.score DESC, r.item_id DESC
    LIMIT limit_count
  )
  -- ── Phase C: hydrate ONLY the winning page ─────────────────────────────────
  SELECT
    w.item_type, w.item_id, w.score,
    COALESCE(t.created_at, p.created_at) AS created_at,
    COALESCE(t.updated_at, p.updated_at) AS updated_at,
    COALESCE(t.title, p.title) AS title,
    COALESCE(t.content, p.content) AS content,
    COALESCE(t.content_json, p.content_json) AS content_json,
    COALESCE(t.image_url, p.image_url) AS image_url,
    t.image_urls,
    COALESCE(t.attachments, p.attachments) AS attachments,
    t.tags,
    t.post_count,
    COALESCE(t.user_id, p.author_id) AS author_id,
    u.username::TEXT AS author_username,
    u.display_name::TEXT AS author_display_name,
    u.nickname_emoji_id AS author_nickname_emoji_id,
    COALESCE(u.is_anonymous, FALSE) AS author_is_anonymous,
    u.avatar_url AS author_avatar_url,
    t.board_id,
    b.slug::TEXT AS board_slug,
    b.name::TEXT AS board_name,
    COALESCE(b.is_gomosub, FALSE) AS board_is_gomosub,
    t.section_id,
    ts.slug::TEXT AS section_slug,
    ts.name::TEXT AS section_name,
    ts.icon::TEXT AS section_icon,
    t.subsection_id,
    tss.slug::TEXT AS subsection_slug,
    tss.name::TEXT AS subsection_name,
    p.user_id AS wall_user_id,
    COALESCE(t.upvotes_count, p.upvotes_count, 0)::BIGINT AS likes_count,
    COALESCE(t.post_count, p.comments_count, 0)::BIGINT AS comments_count,
    COALESCE(p.reposts_count, 0)::BIGINT AS reposts_count,
    CASE WHEN user_uuid IS NULL THEN FALSE
         ELSE EXISTS (
           SELECT 1 FROM thread_votes tl
           WHERE tl.thread_id = w.item_id AND tl.user_id = user_uuid AND tl.value = 1 AND w.item_type = 'thread'
           UNION ALL
           SELECT 1 FROM profile_wall_post_votes wl
           WHERE wl.post_id = w.item_id AND wl.user_id = user_uuid AND wl.value = 1 AND w.item_type = 'wall_post'
           LIMIT 1)
    END AS liked_by_viewer,
    COALESCE(p.views_count, 0)::BIGINT AS views_count,
    COALESCE(t.public_id, p.public_id) AS public_id,
    ow.public_id AS user_public_id,
    au.public_id AS author_public_id,
    COALESCE(t.upvotes_count - t.downvotes_count, p.upvotes_count - p.downvotes_count, 0)::BIGINT AS vote_score,
    COALESCE(
      CASE WHEN w.item_type = 'thread' THEN (
        SELECT v.value FROM thread_votes v
        WHERE v.thread_id = w.item_id AND v.user_id = user_uuid
      ) ELSE (
        SELECT v.value FROM profile_wall_post_votes v
        WHERE v.post_id = w.item_id AND v.user_id = user_uuid
      ) END,
      0
    )::SMALLINT AS my_vote
  FROM winners w
  LEFT JOIN threads t ON t.id = w.item_id AND w.item_type = 'thread'
  LEFT JOIN profile_wall_posts p ON p.id = w.item_id AND w.item_type = 'wall_post'
  LEFT JOIN users u ON u.id = COALESCE(t.user_id, p.author_id)
  LEFT JOIN users au ON au.id = COALESCE(t.user_id, p.author_id)
  LEFT JOIN users ow ON ow.id = p.user_id
  LEFT JOIN boards b ON b.id = t.board_id
  LEFT JOIN thread_sections ts ON ts.id = t.section_id
  LEFT JOIN thread_subsections tss ON tss.id = t.subsection_id
  ORDER BY w.score DESC, w.item_id DESC;
$$;

ALTER FUNCTION get_user_feed(UUID, INT, TIMESTAMPTZ, DOUBLE PRECISION, UUID)
  SET plan_cache_mode = force_custom_plan;

GRANT EXECUTE ON FUNCTION get_user_feed(UUID, INT, TIMESTAMPTZ, DOUBLE PRECISION, UUID) TO gomo6;
