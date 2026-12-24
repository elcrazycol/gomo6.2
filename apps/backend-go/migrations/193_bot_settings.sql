-- 193_bot_settings.sql
-- Bot profile settings exposed through the Bot API: short description, menu
-- button configuration. Display name and description already live in bots.

ALTER TABLE bots
    ADD COLUMN IF NOT EXISTS short_description TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS menu_button JSONB NOT NULL DEFAULT '{"type":"commands"}'::jsonb;
