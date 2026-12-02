-- Typed reactions for posts and threads. Existing likes become heart reactions
-- without changing the existing row/count semantics.
ALTER TABLE post_likes
    ADD COLUMN IF NOT EXISTS reaction_emoji TEXT NOT NULL DEFAULT '❤️',
    ADD COLUMN IF NOT EXISTS custom_emoji_id UUID REFERENCES custom_emojis(id) ON DELETE SET NULL;

ALTER TABLE thread_likes
    ADD COLUMN IF NOT EXISTS reaction_emoji TEXT NOT NULL DEFAULT '❤️',
    ADD COLUMN IF NOT EXISTS custom_emoji_id UUID REFERENCES custom_emojis(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS user_reaction_settings (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    base_emoji TEXT NOT NULL DEFAULT '❤️',
    base_custom_emoji_id UUID REFERENCES custom_emojis(id) ON DELETE SET NULL,
    quick_custom_emoji_ids UUID[] NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT user_reaction_settings_base_choice CHECK (
        base_custom_emoji_id IS NULL OR base_emoji = ''
    ),
    CONSTRAINT user_reaction_settings_quick_limit CHECK (
        cardinality(quick_custom_emoji_ids) <= 3
    )
);

CREATE INDEX IF NOT EXISTS idx_post_likes_reaction
    ON post_likes (post_id, reaction_emoji, custom_emoji_id);
CREATE INDEX IF NOT EXISTS idx_thread_likes_reaction
    ON thread_likes (thread_id, reaction_emoji, custom_emoji_id);
