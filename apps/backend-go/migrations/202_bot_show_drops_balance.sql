-- Bot profile setting: show the bot's drops balance in its profile and chat
-- card. Defaults to false (hidden); toggled through the Bot API or WitchHutBot.
ALTER TABLE bots
    ADD COLUMN IF NOT EXISTS show_drops_balance BOOLEAN NOT NULL DEFAULT false;
