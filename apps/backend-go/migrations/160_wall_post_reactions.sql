-- Typed reactions for profile-wall post likes, mirroring post_likes /
-- thread_likes (migration 158). Existing wall likes become heart reactions
-- without changing the row/count semantics.
ALTER TABLE profile_wall_post_likes
    ADD COLUMN IF NOT EXISTS reaction_emoji TEXT NOT NULL DEFAULT '❤️',
    ADD COLUMN IF NOT EXISTS custom_emoji_id UUID REFERENCES custom_emojis(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_profile_wall_post_likes_reaction
    ON profile_wall_post_likes (post_id, reaction_emoji, custom_emoji_id);
