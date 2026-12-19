-- 177_drop_legacy_feed_and_sections.sql
--
-- The feed is ranked in Go (internal/feed) and topics no longer have sections.
-- Drop the dead SQL ranking function and the retired section/subsection tables
-- and foreign-key columns.

DROP FUNCTION IF EXISTS get_user_feed(UUID, INT, TIMESTAMPTZ, DOUBLE PRECISION, UUID);
DROP FUNCTION IF EXISTS get_user_feed(UUID, INT, INT);
DROP FUNCTION IF EXISTS get_user_feed();

ALTER TABLE threads DROP COLUMN IF EXISTS subsection_id;
ALTER TABLE threads DROP COLUMN IF EXISTS section_id;

DROP TABLE IF EXISTS thread_subsections;
DROP TABLE IF EXISTS thread_sections;
