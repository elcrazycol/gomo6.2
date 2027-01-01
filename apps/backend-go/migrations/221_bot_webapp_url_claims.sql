-- Anti-impersonation: canonical Web App URL claims. A Mini App URL registered
-- by one owner cannot be reused as a web_app entry point by another owner's bot.
CREATE TABLE IF NOT EXISTS bot_webapp_urls (
    url TEXT PRIMARY KEY,
    bot_id UUID NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bot_webapp_urls_bot ON bot_webapp_urls (bot_id);
