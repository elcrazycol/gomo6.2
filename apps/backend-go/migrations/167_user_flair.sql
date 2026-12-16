-- 167_user_flair.sql
-- Short single-line profile flair (up to 100 Unicode code points), rendered
-- directly below @username in the profile header and governed by its own
-- privacy v2 audience (`flair_visibility`).

ALTER TABLE users ADD COLUMN IF NOT EXISTS flair TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_flair_length'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_flair_length
      CHECK (flair IS NULL OR char_length(flair) <= 100);
  END IF;
END $$;
