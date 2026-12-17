-- 176_feed_rework.sql
--
-- Foundation for the Go feed ranker:
--   * thread views (table + denormalized counter + trigger), mirroring wall posts;
--   * feed feedback («не интересно») per viewer/item;
--   * profile visits (for author-interest signals);
--   * indexes for bounded candidate queries;
--   * repair threads.tags->topic_tags cache (jsonb array default previously
--     turned `[] || {topic_tags}` into an array wrapper) and include thread
--     views in the legacy base_score trigger.

-- ─── 1. Thread views ────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS thread_views (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    thread_id UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    viewer_id UUID REFERENCES users(id) ON DELETE CASCADE,
    viewer_key TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (thread_id, viewer_id),
    UNIQUE (thread_id, viewer_key)
);

CREATE INDEX IF NOT EXISTS idx_thread_views_thread_id ON thread_views(thread_id);
CREATE INDEX IF NOT EXISTS idx_thread_views_viewer_id ON thread_views(viewer_id);

ALTER TABLE threads ADD COLUMN IF NOT EXISTS views_count INTEGER NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION trg_thread_views_changed()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE threads SET views_count = views_count + 1 WHERE id = NEW.thread_id;
    RETURN NEW;
  ELSE
    UPDATE threads SET views_count = GREATEST(0, views_count - 1) WHERE id = OLD.thread_id;
    RETURN OLD;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_thread_views_ai ON thread_views;
DROP TRIGGER IF EXISTS trg_thread_views_ad ON thread_views;
CREATE TRIGGER trg_thread_views_ai AFTER INSERT ON thread_views
  FOR EACH ROW EXECUTE FUNCTION trg_thread_views_changed();
CREATE TRIGGER trg_thread_views_ad AFTER DELETE ON thread_views
  FOR EACH ROW EXECUTE FUNCTION trg_thread_views_changed();

-- Keep legacy base_score in sync with thread views as well.
CREATE OR REPLACE FUNCTION trg_threads_refresh_base_score()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.base_score := feed_base_score(
    NEW.created_at,
    COALESCE(NEW.likes_count, 0) + COALESCE(NEW.upvotes_count, 0),
    COALESCE(NEW.post_count, 0),
    0,
    COALESCE(NEW.views_count, 0));
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_threads_base_score ON threads;
CREATE TRIGGER trg_threads_base_score
  BEFORE INSERT OR UPDATE ON threads
  FOR EACH ROW EXECUTE FUNCTION trg_threads_refresh_base_score();

-- ─── 2. Feed feedback («не интересно») ──────────────────────────────────────

CREATE TABLE IF NOT EXISTS feed_feedback (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_type TEXT NOT NULL CHECK (item_type IN ('thread', 'wall_post')),
    item_id UUID NOT NULL,
    author_id UUID REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL DEFAULT 'not_interested' CHECK (action IN ('not_interested')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, item_type, item_id)
);

CREATE INDEX IF NOT EXISTS idx_feed_feedback_user_created
    ON feed_feedback(user_id, created_at DESC);

-- ─── 3. Profile visits ──────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS profile_views (
    viewer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (viewer_id, profile_id),
    CHECK (viewer_id <> profile_id)
);

CREATE INDEX IF NOT EXISTS idx_profile_views_profile ON profile_views(profile_id, viewed_at DESC);

-- ─── 4. Candidate-query indexes ─────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS idx_threads_feed_recent
    ON threads(created_at DESC, id DESC) WHERE channel_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_wall_posts_feed_recent
    ON profile_wall_posts(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_posts_user_created
    ON posts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wall_comments_user_created
    ON profile_wall_post_comments(user_id, created_at DESC);

-- ─── 5. Repair threads.tags->topic_tags cache ────────────────────────────────
-- The column default is '[]'::jsonb, so `[] || {"topic_tags": ...}` produced
-- an ARRAY wrapper. Normalize any array/legacy value into an object and rebuild
-- topic_tags from the relational source of truth (thread_tags).

UPDATE threads t
SET tags = COALESCE(
        CASE WHEN jsonb_typeof(t.tags) = 'object' THEN t.tags ELSE '{}'::jsonb END,
        '{}'::jsonb
    ) || jsonb_build_object('topic_tags', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'id', tg.id, 'slug', tg.slug, 'name', tg.name, 'status', tg.status
        ) ORDER BY tt.created_at, tg.name)
        FROM thread_tags tt
        JOIN tags tg ON tg.id = tt.tag_id
        WHERE tt.thread_id = t.id
    ), '[]'::jsonb))
WHERE jsonb_typeof(t.tags) IS DISTINCT FROM 'object'
   OR EXISTS (SELECT 1 FROM thread_tags WHERE thread_id = t.id);
