-- 169_bio_attachments.sql
-- Attachment metadata pool for rich profile bio media blocks (images, videos,
-- galleries). Stored next to bio_json and stripped with it by bio privacy.
ALTER TABLE users ADD COLUMN IF NOT EXISTS bio_attachments JSONB;
