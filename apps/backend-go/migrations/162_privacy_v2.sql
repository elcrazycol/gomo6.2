-- Privacy v2: a single, predictable configuration for every visibility
-- toggle. The legacy columns stay for backwards compatibility and are kept in
-- sync by the API; the authoritative source for the new UI is `visibility`
-- (JSONB) plus `preset`.
--
-- Keys in `visibility` are documented in internal/privacy/config.go. Values are
-- either audiences ("everyone" | "friends" | "nobody") or booleans for binary
-- switches (search / metadata / anonymous).

ALTER TABLE privacy_settings ADD COLUMN IF NOT EXISTS preset TEXT NOT NULL DEFAULT 'public';
ALTER TABLE privacy_settings ADD COLUMN IF NOT EXISTS visibility JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE privacy_settings ADD COLUMN IF NOT EXISTS anonymous_mode BOOLEAN NOT NULL DEFAULT false;

-- Backfill from the old flags so deploying v2 does not silently make existing
-- private users public. The API will keep both representations in sync from now
-- on; this is a one-time translation of the old semantics.
UPDATE privacy_settings
SET visibility = jsonb_build_object(
    'profile_visibility',       CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'avatar_visibility',        CASE WHEN COALESCE(private_profile, false) OR COALESCE(private_hide_avatar, false) THEN 'friends' ELSE 'everyone' END,
    'banner_visibility',        CASE WHEN COALESCE(private_profile, false) OR COALESCE(private_hide_avatar, false) THEN 'friends' ELSE 'everyone' END,
    'bio_visibility',           CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'counters_visibility',      CASE WHEN COALESCE(private_profile, false) OR COALESCE(private_hide_stats, false) THEN 'friends' ELSE 'everyone' END,
    'join_date_visibility',     CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'public_id_visibility',     CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'badges_visibility',        CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'theme_visibility',         CASE WHEN COALESCE(private_profile, false) OR COALESCE(private_hide_avatar, false) THEN 'friends' ELSE 'everyone' END,
    'online_visibility',        CASE WHEN COALESCE(show_online_status, true) = false THEN 'nobody' WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'last_seen_visibility',     CASE WHEN COALESCE(show_last_seen, true) = false THEN 'nobody' WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'threads_visibility',       CASE WHEN COALESCE(private_profile, false) AND COALESCE(private_hide_threads, true) THEN 'friends' ELSE 'everyone' END,
    'replies_visibility',       CASE WHEN COALESCE(private_profile, false) AND COALESCE(private_hide_threads, true) THEN 'friends' ELSE 'everyone' END,
    'wall_visibility',          CASE WHEN COALESCE(private_profile, false) OR COALESCE(private_hide_wall, false) THEN 'friends' ELSE 'everyone' END,
    'likes_given_visibility',   CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'likes_received_visibility',CASE WHEN COALESCE(private_profile, false) OR COALESCE(private_hide_stats, false) THEN 'friends' ELSE 'everyone' END,
    'reactions_visibility',     CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'albums_visibility',        CASE WHEN COALESCE(private_profile, false) OR COALESCE(private_hide_wall, false) THEN 'friends' ELSE 'everyone' END,
    'stories_visibility',       CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'gifts_visibility',         CASE WHEN COALESCE(private_profile, false) AND COALESCE(private_hide_gifts, true) THEN 'friends' ELSE 'everyone' END,
    'achievements_visibility',  CASE WHEN COALESCE(private_profile, false) AND COALESCE(private_hide_achievements, true) THEN 'friends' ELSE 'everyone' END,
    'stats_visibility',         CASE WHEN COALESCE(private_profile, false) OR COALESCE(private_hide_stats, false) THEN 'friends' WHEN COALESCE(show_profile_stats, true) = false THEN 'nobody' ELSE 'everyone' END,
    'friends_visibility',       CASE WHEN COALESCE(private_profile, false) AND COALESCE(private_hide_friends, true) THEN 'friends' ELSE 'everyone' END,
    'subscribers_visibility',   CASE WHEN COALESCE(private_profile, false) AND COALESCE(private_hide_friends, true) THEN 'friends' ELSE 'everyone' END,
    'subscriptions_visibility', CASE WHEN COALESCE(private_profile, false) AND COALESCE(private_hide_friends, true) THEN 'friends' ELSE 'everyone' END,
    'communities_visibility',   CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'roles_visibility',         CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'search_users',             NOT COALESCE(private_profile, false),
    'search_content',           true,
    'search_by_username',       COALESCE(allow_search_by_username, true) AND NOT COALESCE(private_profile, false),
    'search_by_public_id',      COALESCE(allow_search_by_id, true) AND NOT COALESCE(private_profile, false),
    'search_engines',           NOT COALESCE(hide_profile_from_search, false),
    'wall_posts_policy',        CASE WHEN COALESCE(allow_wall_posts_from_others, true) THEN 'everyone' ELSE 'friends' END,
    'dm_policy',                CASE WHEN COALESCE(allow_direct_messages, true) THEN 'everyone' ELSE 'friends' END,
    'mentions_policy',          CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'follows_policy',           CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'invites_policy',           CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'replies_policy',           CASE WHEN COALESCE(private_profile, false) THEN 'friends' ELSE 'everyone' END,
    'show_detailed_stats',      COALESCE(show_detailed_stats, false),
    'stats_metrics',            COALESCE(stats_visibility, '{}'::jsonb),
    'avatar_history_visibility',CASE WHEN COALESCE(private_profile, false) OR COALESCE(private_hide_avatar, false) THEN 'friends' ELSE 'everyone' END,
    'strip_metadata',           COALESCE(remove_image_metadata, true)
)
WHERE visibility = '{}'::jsonb;

UPDATE privacy_settings
SET preset = CASE
    WHEN anonymous_mode THEN 'anonymous'
    WHEN COALESCE(private_profile, false) THEN 'private'
    ELSE 'public'
END
WHERE preset = 'public';
