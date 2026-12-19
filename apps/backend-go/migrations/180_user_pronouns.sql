-- 180_user_pronouns.sql
-- Optional short pronoun label shown next to the profile name («он/его»,
-- «она/её», «они/их»). Slash-separated: 2–3 non-empty parts (1 or 2 slashes),
-- at most 15 Unicode code points in total.

ALTER TABLE users ADD COLUMN IF NOT EXISTS pronouns TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_pronouns_length'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_pronouns_length
      CHECK (pronouns IS NULL OR char_length(pronouns) <= 15);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_pronouns_format'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT users_pronouns_format
      CHECK (pronouns IS NULL OR pronouns ~ '^[^/]+(/[^/]+){1,2}$');
  END IF;
END $$;
