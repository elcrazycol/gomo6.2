-- 206_award_grant_after.sql
--
-- Optional "grant no earlier than" date for hand-granted awards (event/holiday
-- badges). NULL means no restriction. Both manual grants and the automatic
-- issuance evaluator refuse to issue the award before this instant; the
-- hourly auto-award loop will pick it up once the date arrives.
ALTER TABLE achievements ADD COLUMN IF NOT EXISTS grant_after TIMESTAMPTZ;

COMMENT ON COLUMN achievements.grant_after IS
    'Optional earliest instant at which a hand-granted award may be issued (manual and auto). NULL = unrestricted.';
