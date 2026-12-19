-- 181_flair_custom_emoji_length.sql
-- Custom emoji in flair are stored as `[e:<uuid>]` tokens (~40 chars each), but
-- they count as ONE visible character (the limit stays 100 visible chars,
-- enforced in profiles.NormalizeFlair). Relax the raw storage CHECK from 100
-- to 4000 chars so up to 100 emoji tokens fit.

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_flair_length;

ALTER TABLE users
  ADD CONSTRAINT users_flair_length
  CHECK (flair IS NULL OR char_length(flair) <= 4000);
