-- 204_aura_report_profile_field_targets.sql
--
-- Per-field profile reports (username / avatar / bio / flair) point at the
-- profile owner's user id as target_id. The aura trust trigger resolves the
-- target author at insert time; teach it that these target types belong to
-- the user whose id they carry, so confirmed reports still affect trust
-- exactly like `user` reports do. Existing rows cannot use the new target
-- types yet, but backfill defensively in case one was inserted manually.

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
    ELSIF NEW.target_type IN ('profile_username', 'profile_avatar', 'profile_bio', 'profile_flair') THEN
      NEW.target_author_id := NEW.target_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

UPDATE content_reports
SET target_author_id = target_id
WHERE target_author_id IS NULL
  AND target_type IN ('profile_username', 'profile_avatar', 'profile_bio', 'profile_flair');
