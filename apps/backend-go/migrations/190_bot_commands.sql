-- 190_bot_commands.sql
-- Bot command menu (setMyCommands/getMyCommands): ordered [{command, description}]
-- shown in the messenger composer when a user starts typing "/" in a bot chat.

ALTER TABLE bots
    ADD COLUMN IF NOT EXISTS commands JSONB NOT NULL DEFAULT '[]'::jsonb;
