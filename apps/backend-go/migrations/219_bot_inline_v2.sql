-- Inline mode v2: switch_pm prompt fields on pending inline queries.
ALTER TABLE bot_inline_queries
    ADD COLUMN IF NOT EXISTS switch_pm_text TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS switch_pm_parameter TEXT NOT NULL DEFAULT '';
