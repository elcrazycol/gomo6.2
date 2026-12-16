-- 168_profile_flair_css.sql
-- Custom paint (solid colour / gradient) for the profile flair, edited in the
-- Profile Studio. Stores a sanitized CSS declaration list, like username_css.
ALTER TABLE profile_customization ADD COLUMN IF NOT EXISTS flair_css TEXT;
