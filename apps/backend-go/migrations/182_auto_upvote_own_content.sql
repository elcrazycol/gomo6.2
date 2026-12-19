-- 182_auto_upvote_own_content.sql
-- Every newly created thread / profile wall post starts with the author's own
-- upvote already in the vote table, so the content opens with +1 from its
-- author. The author can still remove it (PUT vote value 0 deletes the row) or
-- switch to a downvote — the triggers only run on INSERT of the content.
--
-- Existing content is backfilled the same way where the author has no vote
-- yet; an existing explicit vote (up or down) is left untouched.

CREATE OR REPLACE FUNCTION trg_auto_upvote_thread()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    INSERT INTO thread_votes (thread_id, user_id, value, created_at, updated_at)
    VALUES (NEW.id, NEW.user_id, 1, NOW(), NOW())
    ON CONFLICT (thread_id, user_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_threads_auto_upvote ON threads;
CREATE TRIGGER trg_threads_auto_upvote
  AFTER INSERT ON threads
  FOR EACH ROW EXECUTE FUNCTION trg_auto_upvote_thread();

CREATE OR REPLACE FUNCTION trg_auto_upvote_wall_post()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.author_id IS NOT NULL THEN
    INSERT INTO profile_wall_post_votes (post_id, user_id, value, created_at, updated_at)
    VALUES (NEW.id, NEW.author_id, 1, NOW(), NOW())
    ON CONFLICT (post_id, user_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profile_wall_posts_auto_upvote ON profile_wall_posts;
CREATE TRIGGER trg_profile_wall_posts_auto_upvote
  AFTER INSERT ON profile_wall_posts
  FOR EACH ROW EXECUTE FUNCTION trg_auto_upvote_wall_post();

-- Backfill existing authored content (counters are updated by the existing
-- vote-table triggers; authors' own earlier votes win via ON CONFLICT).
INSERT INTO thread_votes (thread_id, user_id, value, created_at, updated_at)
SELECT t.id, t.user_id, 1, NOW(), NOW()
FROM threads t
WHERE t.user_id IS NOT NULL
ON CONFLICT (thread_id, user_id) DO NOTHING;

INSERT INTO profile_wall_post_votes (post_id, user_id, value, created_at, updated_at)
SELECT p.id, p.author_id, 1, NOW(), NOW()
FROM profile_wall_posts p
WHERE p.author_id IS NOT NULL
ON CONFLICT (post_id, user_id) DO NOTHING;
