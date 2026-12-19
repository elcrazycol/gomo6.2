-- 178_feed_events.sql
--
-- Minimal feed exposure/click analytics: one append-only table populated by
-- POST /api/rpc/record_feed_events. Used for the admin «Статистика ленты» page
-- (impressions / clicks / CTR overall, by day and per item).

CREATE TABLE IF NOT EXISTS feed_events (
    id         BIGSERIAL PRIMARY KEY,
    user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
    viewer_key TEXT,
    item_type  TEXT NOT NULL CHECK (item_type IN ('thread', 'wall_post')),
    item_id    UUID NOT NULL,
    event      TEXT NOT NULL CHECK (event IN ('impression', 'click')),
    position   INTEGER,
    score      DOUBLE PRECISION,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_feed_events_created
    ON feed_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_events_item
    ON feed_events(item_type, item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feed_events_user
    ON feed_events(user_id, created_at DESC);
