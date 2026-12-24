-- 187_activity_pass.sql
-- Activity Pass: free seasonal battle pass. Progress comes from the append-only
-- activity ledger (`user_activity_events`) and daily quest claims, weighted and
-- capped per UTC day by the season config; rewards are drops and chests.
-- See docs/wiki/ACTIVITY_PASS.md.
--
--   * pass_seasons — one row per season; config JSONB holds the XP formula,
--     per-source weights/caps, rewards and grace window. Missing keys are
--     filled with Go defaults, so `{}` is a valid config.
--   * pass_xp_events — idempotent XP ledger. PK over the source means a
--     replayed event or a backfill re-run can never award twice; `day` is
--     the UTC day used for daily caps.
--   * pass_progress — materialized (user, season) → xp, level for the
--     leaderboard and cheap reads; rebuildable from pass_xp_events.
--   * pass_claims — idempotent claim ledger, one row per (user, season, level).
--   * pass_chests — pass chest inventory; same shape as daily_chests so the
--     existing chest-opening mechanic can be reused.

CREATE TABLE IF NOT EXISTS pass_seasons (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    number      INTEGER NOT NULL UNIQUE,
    name        TEXT NOT NULL DEFAULT '',
    starts_at   TIMESTAMPTZ NOT NULL,
    ends_at     TIMESTAMPTZ NOT NULL,
    config      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Set once the retroactive XP replay (Backfill) has run for this season.
    backfilled_at TIMESTAMPTZ,
    CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS pass_xp_events (
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    season_id    UUID NOT NULL REFERENCES pass_seasons(id) ON DELETE CASCADE,
    source_type  TEXT NOT NULL,
    source_id    TEXT NOT NULL,
    occurred_at  TIMESTAMPTZ NOT NULL,
    day          DATE NOT NULL,
    points       INTEGER NOT NULL CHECK (points > 0),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (season_id, user_id, source_type, source_id)
);

-- Daily-cap probe: count of awards for one (user, season, day, source type).
CREATE INDEX IF NOT EXISTS idx_pass_xp_events_cap
    ON pass_xp_events (season_id, user_id, day, source_type);

CREATE TABLE IF NOT EXISTS pass_progress (
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    season_id   UUID NOT NULL REFERENCES pass_seasons(id) ON DELETE CASCADE,
    xp          INTEGER NOT NULL DEFAULT 0,
    level       INTEGER NOT NULL DEFAULT 0,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, season_id)
);

CREATE INDEX IF NOT EXISTS idx_pass_progress_leaderboard
    ON pass_progress (season_id, xp DESC, updated_at);

CREATE TABLE IF NOT EXISTS pass_claims (
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    season_id   UUID NOT NULL REFERENCES pass_seasons(id) ON DELETE CASCADE,
    level       INTEGER NOT NULL,
    rewards     JSONB NOT NULL DEFAULT '[]'::jsonb,
    claimed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, season_id, level)
);

CREATE TABLE IF NOT EXISTS pass_chests (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    season_id     UUID NOT NULL REFERENCES pass_seasons(id) ON DELETE CASCADE,
    level         INTEGER NOT NULL,
    mechanic      TEXT NOT NULL DEFAULT 'rarity_chest',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    opened_at     TIMESTAMPTZ,
    reward_drops  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_pass_chests_user_open
    ON pass_chests (user_id) WHERE opened_at IS NULL;

-- Seed season 1 (3 months from migration time). Config defaults are applied
-- by internal/activitypass when the row is read.
INSERT INTO pass_seasons (number, name, starts_at, ends_at)
SELECT 1, 'Сезон 1', date_trunc('day', NOW()), date_trunc('day', NOW()) + INTERVAL '90 days'
WHERE NOT EXISTS (SELECT 1 FROM pass_seasons);
