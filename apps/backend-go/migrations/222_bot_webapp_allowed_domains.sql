-- Optional per-bot allowlist of hostnames for Web App URLs. Empty array = any
-- hosting passing the URL policy. Entries are lowercase hostnames or
-- "*.example.com" wildcards (subdomains), managed from WitchHutBot.
ALTER TABLE bots
    ADD COLUMN IF NOT EXISTS web_app_allowed_domains JSONB NOT NULL DEFAULT '[]'::jsonb;
