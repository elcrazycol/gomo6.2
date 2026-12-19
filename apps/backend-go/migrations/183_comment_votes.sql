-- 183_comment_votes.sql
--
-- Up/down votes for comments: thread replies (`posts`) and profile wall
-- comments (`profile_wall_post_comments`). Replaces the old comment like
-- tables and starts every new comment with its author's own upvote.
--
-- What changes:
--   * new post_votes / profile_wall_comment_votes tables, one exclusive
--     +1/-1 vote per user/comment (same model as thread_votes /
--     profile_wall_post_votes from migration 171)
--   * upvotes_count / downvotes_count counter columns + triggers on `posts`
--     and `profile_wall_post_comments`
--   * old post_likes / profile_wall_comment_likes rows become upvotes and are
--     removed from the old like tables
--   * AFTER INSERT triggers auto-upvote every comment by its author; existing
--     comments are backfilled the same way (an explicit vote wins via
--     ON CONFLICT DO NOTHING)
--
-- Counters are maintained atomically by DB triggers, so the API only writes
-- the vote row and reads the columns back.

-- ─── 1. Vote tables ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS post_votes (
    post_id    UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    value      SMALLINT NOT NULL CHECK (value IN (-1, 1)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_post_votes_user_created
    ON post_votes (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS profile_wall_comment_votes (
    comment_id UUID NOT NULL REFERENCES profile_wall_post_comments(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    value      SMALLINT NOT NULL CHECK (value IN (-1, 1)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (comment_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_profile_wall_comment_votes_user_created
    ON profile_wall_comment_votes (user_id, created_at DESC);

-- ─── 2. Counter columns ────────────────────────────────────────────────────

ALTER TABLE posts ADD COLUMN IF NOT EXISTS upvotes_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS downvotes_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE profile_wall_post_comments ADD COLUMN IF NOT EXISTS upvotes_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE profile_wall_post_comments ADD COLUMN IF NOT EXISTS downvotes_count INTEGER NOT NULL DEFAULT 0;

-- ─── 3. Counter triggers ───────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION trg_post_votes_changed()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE posts
       SET upvotes_count = upvotes_count + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END,
           downvotes_count = downvotes_count + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END
     WHERE id = NEW.post_id;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.post_id <> NEW.post_id THEN
      UPDATE posts
         SET upvotes_count = GREATEST(0, upvotes_count - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END),
             downvotes_count = GREATEST(0, downvotes_count - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END)
       WHERE id = OLD.post_id;
      UPDATE posts
         SET upvotes_count = upvotes_count + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END,
             downvotes_count = downvotes_count + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END
       WHERE id = NEW.post_id;
    ELSE
      UPDATE posts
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
    UPDATE posts
       SET upvotes_count = GREATEST(0, upvotes_count - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END),
           downvotes_count = GREATEST(0, downvotes_count - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END)
     WHERE id = OLD.post_id;
    RETURN OLD;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_post_votes_ai ON post_votes;
DROP TRIGGER IF EXISTS trg_post_votes_au ON post_votes;
DROP TRIGGER IF EXISTS trg_post_votes_ad ON post_votes;
CREATE TRIGGER trg_post_votes_ai AFTER INSERT ON post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_post_votes_changed();
CREATE TRIGGER trg_post_votes_au AFTER UPDATE ON post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_post_votes_changed();
CREATE TRIGGER trg_post_votes_ad AFTER DELETE ON post_votes
  FOR EACH ROW EXECUTE FUNCTION trg_post_votes_changed();

CREATE OR REPLACE FUNCTION trg_wall_comment_votes_changed()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE profile_wall_post_comments
       SET upvotes_count = upvotes_count + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END,
           downvotes_count = downvotes_count + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END
     WHERE id = NEW.comment_id;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.comment_id <> NEW.comment_id THEN
      UPDATE profile_wall_post_comments
         SET upvotes_count = GREATEST(0, upvotes_count - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END),
             downvotes_count = GREATEST(0, downvotes_count - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END)
       WHERE id = OLD.comment_id;
      UPDATE profile_wall_post_comments
         SET upvotes_count = upvotes_count + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END,
             downvotes_count = downvotes_count + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END
       WHERE id = NEW.comment_id;
    ELSE
      UPDATE profile_wall_post_comments
         SET upvotes_count = GREATEST(0, upvotes_count
               - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END
               + CASE WHEN NEW.value = 1 THEN 1 ELSE 0 END),
             downvotes_count = GREATEST(0, downvotes_count
               - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END
               + CASE WHEN NEW.value = -1 THEN 1 ELSE 0 END)
       WHERE id = NEW.comment_id;
    END IF;
    RETURN NEW;
  ELSE
    UPDATE profile_wall_post_comments
       SET upvotes_count = GREATEST(0, upvotes_count - CASE WHEN OLD.value = 1 THEN 1 ELSE 0 END),
           downvotes_count = GREATEST(0, downvotes_count - CASE WHEN OLD.value = -1 THEN 1 ELSE 0 END)
     WHERE id = OLD.comment_id;
    RETURN OLD;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_wall_comment_votes_ai ON profile_wall_comment_votes;
DROP TRIGGER IF EXISTS trg_wall_comment_votes_au ON profile_wall_comment_votes;
DROP TRIGGER IF EXISTS trg_wall_comment_votes_ad ON profile_wall_comment_votes;
CREATE TRIGGER trg_wall_comment_votes_ai AFTER INSERT ON profile_wall_comment_votes
  FOR EACH ROW EXECUTE FUNCTION trg_wall_comment_votes_changed();
CREATE TRIGGER trg_wall_comment_votes_au AFTER UPDATE ON profile_wall_comment_votes
  FOR EACH ROW EXECUTE FUNCTION trg_wall_comment_votes_changed();
CREATE TRIGGER trg_wall_comment_votes_ad AFTER DELETE ON profile_wall_comment_votes
  FOR EACH ROW EXECUTE FUNCTION trg_wall_comment_votes_changed();

-- ─── 4. Auto-upvote own comments ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION trg_auto_upvote_thread_comment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    INSERT INTO post_votes (post_id, user_id, value, created_at, updated_at)
    VALUES (NEW.id, NEW.user_id, 1, NOW(), NOW())
    ON CONFLICT (post_id, user_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_posts_auto_upvote ON posts;
CREATE TRIGGER trg_posts_auto_upvote
  AFTER INSERT ON posts
  FOR EACH ROW EXECUTE FUNCTION trg_auto_upvote_thread_comment();

CREATE OR REPLACE FUNCTION trg_auto_upvote_wall_comment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    INSERT INTO profile_wall_comment_votes (comment_id, user_id, value, created_at, updated_at)
    VALUES (NEW.id, NEW.user_id, 1, NOW(), NOW())
    ON CONFLICT (comment_id, user_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_wall_comments_auto_upvote ON profile_wall_post_comments;
CREATE TRIGGER trg_wall_comments_auto_upvote
  AFTER INSERT ON profile_wall_post_comments
  FOR EACH ROW EXECUTE FUNCTION trg_auto_upvote_wall_comment();

-- ─── 5. Migrate old comment likes into upvotes ─────────────────────────────

INSERT INTO post_votes (post_id, user_id, value, created_at, updated_at)
SELECT post_id, user_id, 1, COALESCE(created_at, NOW()), COALESCE(created_at, NOW())
FROM post_likes
ON CONFLICT (post_id, user_id) DO NOTHING;

DELETE FROM post_likes;

INSERT INTO profile_wall_comment_votes (comment_id, user_id, value, created_at, updated_at)
SELECT comment_id, user_id, 1, COALESCE(created_at, NOW()), COALESCE(created_at, NOW())
FROM profile_wall_comment_likes
ON CONFLICT (comment_id, user_id) DO NOTHING;

DELETE FROM profile_wall_comment_likes;

-- ─── 6. Backfill the author's own upvote on existing comments ──────────────

INSERT INTO post_votes (post_id, user_id, value, created_at, updated_at)
SELECT p.id, p.user_id, 1, p.created_at, p.created_at
FROM posts p
WHERE p.user_id IS NOT NULL
ON CONFLICT (post_id, user_id) DO NOTHING;

INSERT INTO profile_wall_comment_votes (comment_id, user_id, value, created_at, updated_at)
SELECT c.id, c.user_id, 1, c.created_at, c.created_at
FROM profile_wall_post_comments c
WHERE c.user_id IS NOT NULL
ON CONFLICT (comment_id, user_id) DO NOTHING;

-- ─── 7. Reconcile counters exactly after the data move ─────────────────────

UPDATE posts p SET
  upvotes_count = (SELECT COUNT(*)::int FROM post_votes v WHERE v.post_id = p.id AND v.value = 1),
  downvotes_count = (SELECT COUNT(*)::int FROM post_votes v WHERE v.post_id = p.id AND v.value = -1);

UPDATE profile_wall_post_comments c SET
  upvotes_count = (SELECT COUNT(*)::int FROM profile_wall_comment_votes v WHERE v.comment_id = c.id AND v.value = 1),
  downvotes_count = (SELECT COUNT(*)::int FROM profile_wall_comment_votes v WHERE v.comment_id = c.id AND v.value = -1);
