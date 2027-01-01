package routes

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/redis/go-redis/v9"
)

// newTestRouter builds the full route table the way main does, but with a
// sqlmock-backed DB, nil Redis (all rate limiters fail open) and optionally
// the WebSocket hub. SetupRoutes must never panic in this configuration.
func newTestRouter(t *testing.T, withHub bool) *gin.Engine {
	return newTestRouterWithRedis(t, withHub, nil)
}

// newTestRouterWithRedis is newTestRouter but with a real (miniredis-backed)
// Redis client so rate-limit paths can be exercised end to end.
func newTestRouterWithRedis(t *testing.T, withHub bool, rdb *redis.Client) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	t.Setenv("ENVIRONMENT", "development")
	t.Setenv("JWT_SECRET", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	// Neutralize S3 config so SetupRoutes deterministically ends up with a nil
	// storageHandler (smoke tests rely on the 501 "Storage not available" path).
	t.Setenv("GARAGE_S3_ENDPOINT", "")
	t.Setenv("GARAGE_S3_ACCESS_KEY", "")
	t.Setenv("GARAGE_S3_SECRET_KEY", "")

	db, _, err := sqlmock.New()
	if err != nil {
		t.Fatalf("failed to start sqlmock: %v", err)
	}
	t.Cleanup(func() { db.Close() })

	var hub *websocket.Hub
	if withHub {
		hub = websocket.NewHub(nil, nil)
	}

	router := gin.New()
	SetupRoutes(router, db, rdb, hub)
	return router
}

// expectedRoutes mirrors every registration in SetupRoutes (nil hub variant).
// Keep in sync when endpoints are added or removed — the test below fails on
// both missing and unexpected routes.
var expectedRoutes = []string{
	// Top-level
	"GET /ready",
	"GET /api/v1/metrics",
	"GET /api/v1/docs/json",
	"POST /api/v1/audio/metadata",

	// Gamification playground (open, stateless)
	"GET /api/v1/gamification/catalog",
	"POST /api/v1/gamification/chests/start",
	"POST /api/v1/gamification/chests/tap",
	"GET /api/v1/test-auth",

	// Auth
	"POST /api/v1/auth/register",
	"POST /api/v1/auth/login",
	"POST /api/v1/auth/refresh",
	"POST /api/v1/auth/logout",
	"GET /api/v1/auth/me",
	"POST /api/v1/auth/password",
	"POST /api/v1/auth/2fa/setup",
	"POST /api/v1/auth/2fa/verify-and-enable",
	"POST /api/v1/auth/2fa/disable",
	"GET /api/v1/auth/2fa/status",
	"POST /api/v1/auth/verify-2fa",
	"GET /api/v1/auth/webauthn/login/begin",
	"POST /api/v1/auth/webauthn/login/finish",
	"POST /api/v1/auth/webauthn/register/begin",
	"POST /api/v1/auth/webauthn/register/finish",
	"GET /api/v1/auth/webauthn/credentials",
	"DELETE /api/v1/auth/webauthn/credentials/:credentialId",
	"GET /api/v1/admin/service/account",
	"POST /api/v1/admin/service/wall",
	"PUT /api/v1/admin/service/wall",
	"DELETE /api/v1/admin/service/wall",
	"POST /api/v1/admin/service/customization",
	"PUT /api/v1/admin/service/customization",
	"POST /api/v1/admin/service/stories",
	"POST /api/v1/admin/service/upload",
	"PUT /api/v1/admin/service/profile",
	"POST /api/v1/auth/webauthn/reauth/begin",
	"POST /api/v1/auth/webauthn/reauth/finish",
	"GET /api/v1/auth/sessions",
	"DELETE /api/v1/auth/sessions",
	"DELETE /api/v1/auth/sessions/:id",

	// Public REST
	"GET /api/v1/search",
	"POST /api/v1/link-preview",
	"GET /api/v1/media/proxy",
	"GET /api/v1/feed",
	"GET /api/v1/profiles",
	"GET /api/v1/profiles/summary",
	"GET /api/v1/profiles/search",
	"GET /api/v1/profiles/mentions",
	"GET /api/v1/profiles/:id",
	"GET /api/v1/boards",
	"GET /api/v1/boards/:id",
	"GET /api/v1/threads",
	"GET /api/v1/threads/:id",
	"GET /api/v1/posts",
	"GET /api/v1/posts/:id",
	"GET /api/v1/invites/:code",
	"GET /api/v1/users/online",
	"GET /api/v1/users/:id/status",
	"POST /api/v1/users/status/bulk",
	"GET /api/v1/actieye",
	"GET /api/v1/users/:id/privacy",
	"GET /api/v1/users/:id/customization",
	"GET /api/v1/users/:id/stats",
	"GET /api/v1/gift_catalog",
	"GET /api/v1/gifts/:giftCatalogID/upgrade-options",
	"GET /api/v1/user_gifts",
	"GET /api/v1/user_gifts/:id",
	"POST /api/v1/client-errors",
	"GET /api/v1/translations",
	"GET /api/v1/quests/progress",
	"POST /api/v1/quests/claim",
	"POST /api/v1/quests/reconcile",
	"POST /api/v1/quests/chests/:id/open",
	"GET /api/v1/quests/daily",
	"POST /api/v1/quests/daily/claim",

	// Activity Pass
	"GET /api/v1/pass/season",
	"GET /api/v1/pass/me",
	"POST /api/v1/pass/claim",
	"GET /api/v1/pass/leaderboard",
	"GET /api/v1/pass/attention",
	"POST /api/v1/pass/chests/:id/open",

	// Push (PWA) — public VAPID key; subscribe/preferences are protected below
	"GET /api/v1/push/vapid-public-key",

	// Universal CRUD tables (static + wildcard, all methods)
	"GET /api/v1/user_roles",
	"GET /api/v1/user_roles/*path",
	"GET /api/v1/gomosub_memberships",
	"GET /api/v1/gomosub_memberships/*path",
	"POST /api/v1/gomosub_memberships",
	"POST /api/v1/gomosub_memberships/*path",
	"PUT /api/v1/gomosub_memberships",
	"PUT /api/v1/gomosub_memberships/*path",
	"DELETE /api/v1/gomosub_memberships",
	"DELETE /api/v1/gomosub_memberships/*path",
	"GET /api/v1/channels",
	"GET /api/v1/channels/*path",
	"POST /api/v1/channels",
	"POST /api/v1/channels/*path",
	"PUT /api/v1/channels",
	"PUT /api/v1/channels/*path",
	"DELETE /api/v1/channels",
	"DELETE /api/v1/channels/*path",
	"GET /api/v1/gomosub_roles",
	"GET /api/v1/gomosub_roles/*path",
	"POST /api/v1/gomosub_roles",
	"POST /api/v1/gomosub_roles/*path",
	"PUT /api/v1/gomosub_roles",
	"PUT /api/v1/gomosub_roles/*path",
	"DELETE /api/v1/gomosub_roles",
	"DELETE /api/v1/gomosub_roles/*path",
	"GET /api/v1/channel_permissions",
	"GET /api/v1/channel_permissions/*path",
	"POST /api/v1/channel_permissions",
	"POST /api/v1/channel_permissions/*path",
	"PUT /api/v1/channel_permissions",
	"PUT /api/v1/channel_permissions/*path",
	"DELETE /api/v1/channel_permissions",
	"DELETE /api/v1/channel_permissions/*path",
	"GET /api/v1/channel_categories",
	"GET /api/v1/channel_categories/*path",
	"POST /api/v1/channel_categories",
	"POST /api/v1/channel_categories/*path",
	"PUT /api/v1/channel_categories",
	"PUT /api/v1/channel_categories/*path",
	"DELETE /api/v1/channel_categories",
	"DELETE /api/v1/channel_categories/*path",
	"GET /api/v1/gomosub_bans",
	"GET /api/v1/gomosub_bans/*path",
	"GET /api/v1/gomosub_member_roles",
	"GET /api/v1/gomosub_member_roles/*path",
	"POST /api/v1/gomosub_member_roles",
	"POST /api/v1/gomosub_member_roles/*path",
	"PUT /api/v1/gomosub_member_roles",
	"PUT /api/v1/gomosub_member_roles/*path",
	"DELETE /api/v1/gomosub_member_roles",
	"DELETE /api/v1/gomosub_member_roles/*path",
	"GET /api/v1/user_session_time",
	"GET /api/v1/user_session_time/*path",
	"POST /api/v1/user_session_time",
	"POST /api/v1/user_session_time/*path",
	"PUT /api/v1/user_session_time",
	"PUT /api/v1/user_session_time/*path",
	"GET /api/v1/user_achievements",
	"GET /api/v1/user_achievements/*path",
	"GET /api/v1/user_awards",
	"GET /api/v1/user_awards/*path",
	"POST /api/v1/admin/awards",
	"PATCH /api/v1/admin/awards",
	"DELETE /api/v1/admin/awards",
	"POST /api/v1/admin/awards/image",
	"PUT /api/v1/admin/awards/rule",
	"DELETE /api/v1/admin/awards/rule",
	"GET /api/v1/admin/awards/rules",
	"POST /api/v1/admin/awards/evaluate",
	"POST /api/v1/admin/awards/grant",
	"POST /api/v1/admin/awards/revoke",
	"GET /api/v1/admin/awards/grants",
	"GET /api/v1/achievements",
	"GET /api/v1/achievements/*path",
	"GET /api/v1/user_terms_acceptance",
	"GET /api/v1/user_terms_acceptance/*path",
	"POST /api/v1/user_terms_acceptance",
	"POST /api/v1/user_terms_acceptance/*path",
	"GET /api/v1/profile_album_posts",
	"GET /api/v1/profile_album_posts/*path",
	"POST /api/v1/profile_album_posts",
	"POST /api/v1/profile_album_posts/*path",
	"DELETE /api/v1/profile_album_posts",
	"DELETE /api/v1/profile_album_posts/*path",
	"GET /api/v1/profile_albums",
	"GET /api/v1/profile_albums/*path",
	"POST /api/v1/profile_albums",
	"POST /api/v1/profile_albums/*path",
	"PUT /api/v1/profile_albums",
	"PUT /api/v1/profile_albums/*path",
	"DELETE /api/v1/profile_albums",
	"DELETE /api/v1/profile_albums/*path",
	"GET /api/v1/profile_customization",
	"GET /api/v1/profile_customization/*path",
	"POST /api/v1/profile_customization",
	"POST /api/v1/profile_customization/*path",
	"GET /api/v1/profile_pinned_threads",
	"GET /api/v1/profile_pinned_threads/*path",
	"POST /api/v1/profile_pinned_threads",
	"DELETE /api/v1/profile_pinned_threads",
	"GET /api/v1/user_placeholders",
	"GET /api/v1/user_placeholders/*path",
	"GET /api/v1/polls",
	"GET /api/v1/polls/*path",
	"GET /api/v1/poll_votes",
	"GET /api/v1/poll_votes/*path",
	"POST /api/v1/poll_votes",
	"POST /api/v1/poll_votes/*path",
	"PUT /api/v1/poll_votes",
	"PUT /api/v1/poll_votes/*path",
	"DELETE /api/v1/poll_votes",
	"DELETE /api/v1/poll_votes/*path",
	"GET /api/v1/tags",
	"GET /api/v1/thread_subscriptions",
	"GET /api/v1/thread_subscriptions/*path",
	"POST /api/v1/thread_subscriptions",
	"POST /api/v1/thread_subscriptions/*path",
	"PUT /api/v1/thread_subscriptions",
	"PUT /api/v1/thread_subscriptions/*path",
	"DELETE /api/v1/thread_subscriptions",
	"DELETE /api/v1/thread_subscriptions/*path",
	"GET /api/v1/privacy_settings",
	"GET /api/v1/privacy_settings/*path",
	"PUT /api/v1/privacy_settings",
	"PUT /api/v1/privacy_settings/*path",
	"POST /api/v1/privacy_settings",
	"POST /api/v1/privacy_settings/*path",
	"GET /api/v1/user_daily_visits",
	"GET /api/v1/user_daily_visits/*path",
	"POST /api/v1/user_daily_visits",
	"POST /api/v1/user_daily_visits/*path",
	"PUT /api/v1/user_daily_visits",
	"PUT /api/v1/user_daily_visits/*path",
	"GET /api/v1/thread_custom_message_visits",
	"GET /api/v1/thread_custom_message_visits/*path",
	"POST /api/v1/thread_custom_message_visits",
	"POST /api/v1/thread_custom_message_visits/*path",
	"PUT /api/v1/thread_custom_message_visits",
	"PUT /api/v1/thread_custom_message_visits/*path",
	"GET /api/v1/profile_wall_posts",
	"GET /api/v1/profile_wall_posts/*path",
	"POST /api/v1/profile_wall_posts",
	"POST /api/v1/profile_wall_posts/*path",
	"PUT /api/v1/profile_wall_posts",
	"PUT /api/v1/profile_wall_posts/*path",
	"DELETE /api/v1/profile_wall_posts",
	"DELETE /api/v1/profile_wall_posts/*path",
	"GET /api/v1/profile_wall_post_comments",
	"GET /api/v1/profile_wall_post_comments/*path",
	"POST /api/v1/profile_wall_post_comments",
	"POST /api/v1/profile_wall_post_comments/*path",
	"PUT /api/v1/profile_wall_post_comments",
	"PUT /api/v1/profile_wall_post_comments/*path",
	"DELETE /api/v1/profile_wall_post_comments",
	"DELETE /api/v1/profile_wall_post_comments/*path",
	"GET /api/v1/profile_wall_post_reactions",
	"GET /api/v1/profile_wall_post_reactions/*path",
	"POST /api/v1/profile_wall_post_reactions",
	"POST /api/v1/profile_wall_post_reactions/*path",
	"PUT /api/v1/profile_wall_post_reactions",
	"PUT /api/v1/profile_wall_post_reactions/*path",
	"DELETE /api/v1/profile_wall_post_reactions",
	"DELETE /api/v1/profile_wall_post_reactions/*path",
	"GET /api/v1/profile_wall_post_reposts",
	"GET /api/v1/profile_wall_post_reposts/*path",
	"POST /api/v1/profile_wall_post_reposts",
	"POST /api/v1/profile_wall_post_reposts/*path",
	"PUT /api/v1/profile_wall_post_reposts",
	"PUT /api/v1/profile_wall_post_reposts/*path",
	"DELETE /api/v1/profile_wall_post_reposts",
	"DELETE /api/v1/profile_wall_post_reposts/*path",
	"GET /api/v1/profile_wall_comment_likes",
	"GET /api/v1/profile_wall_comment_likes/*path",
	"POST /api/v1/profile_wall_comment_likes",
	"POST /api/v1/profile_wall_comment_likes/*path",
	"PUT /api/v1/profile_wall_comment_likes",
	"PUT /api/v1/profile_wall_comment_likes/*path",
	"DELETE /api/v1/profile_wall_comment_likes",
	"DELETE /api/v1/profile_wall_comment_likes/*path",
	"GET /api/v1/gomosub_invites",
	"GET /api/v1/gomosub_invites/*path",
	"GET /api/v1/gomosub_rules_acceptance",
	"GET /api/v1/gomosub_rules_acceptance/*path",
	"POST /api/v1/gomosub_rules_acceptance",
	"POST /api/v1/gomosub_rules_acceptance/*path",
	"PUT /api/v1/gomosub_rules_acceptance",
	"PUT /api/v1/gomosub_rules_acceptance/*path",
	"GET /api/v1/user_settings_changes",
	"GET /api/v1/user_settings_changes/*path",
	"GET /api/v1/emoji_packs/catalog",
	"GET /api/v1/emoji_packs/by-slug/:slug",
	"GET /api/v1/emoji_packs/by-id/:id",
	"POST /api/v1/custom_emojis/resolve",
	"GET /api/v1/sticker_packs/catalog",
	"GET /api/v1/sticker_packs/by-slug/:slug",
	"GET /api/v1/sticker_packs/by-id/:id",
	"GET /api/v1/emoji_packs",
	"GET /api/v1/custom_emojis",
	"GET /api/v1/user_emoji_subscriptions",
	"POST /api/v1/emoji_packs",
	"PUT /api/v1/emoji_packs",
	"PUT /api/v1/emoji_packs/*path",
	"DELETE /api/v1/emoji_packs",
	"DELETE /api/v1/emoji_packs/*path",
	"POST /api/v1/custom_emojis",
	"PUT /api/v1/custom_emojis",
	"PUT /api/v1/custom_emojis/*path",
	"DELETE /api/v1/custom_emojis",
	"DELETE /api/v1/custom_emojis/*path",
	"GET /api/v1/sticker_packs",
	"POST /api/v1/sticker_packs",
	"PUT /api/v1/sticker_packs",
	"PUT /api/v1/sticker_packs/*path",
	"DELETE /api/v1/sticker_packs",
	"DELETE /api/v1/sticker_packs/*path",
	"GET /api/v1/stickers",
	"POST /api/v1/stickers",
	"PUT /api/v1/stickers",
	"PUT /api/v1/stickers/*path",
	"DELETE /api/v1/stickers",
	"DELETE /api/v1/stickers/*path",
	"GET /api/v1/user_sticker_subscriptions",
	"POST /api/v1/user_sticker_subscriptions",
	"DELETE /api/v1/user_sticker_subscriptions",
	"POST /api/v1/user_emoji_subscriptions",
	"DELETE /api/v1/user_emoji_subscriptions",

	// Protected REST
	"POST /api/v1/profiles",
	"PUT /api/v1/profiles/:id",
	"GET /api/v1/privacy/settings",
	"PUT /api/v1/privacy/settings",
	"POST /api/v1/boards",
	"PUT /api/v1/boards/:id",
	"POST /api/v1/boards/:id/invites",
	"GET /api/v1/boards/:id/invites",
	"DELETE /api/v1/boards/:id/invites/:inviteId",
	"POST /api/v1/invites/:code/accept",
	"PUT /api/v1/threads/:id",
	"PUT /api/v1/threads",
	"PUT /api/v1/posts/:id",
	"PUT /api/v1/posts",
	"DELETE /api/v1/threads",
	"DELETE /api/v1/posts",
	"PUT /api/v1/threads/:id/vote",
	"PUT /api/v1/wall-posts/:id/vote",
	"PUT /api/v1/posts/:id/vote",
	"PUT /api/v1/wall-comments/:id/vote",
	"POST /api/v1/posts/:id/like",
	"DELETE /api/v1/posts/:id/like",
	"DELETE /api/v1/posts/:id",
	"PUT /api/v1/threads/:id/reaction",
	"DELETE /api/v1/threads/:id/reaction",
	"GET /api/v1/threads/:id/reactions",
	"GET /api/v1/threads/:id/votes",
	"PUT /api/v1/posts/:id/reaction",
	"DELETE /api/v1/posts/:id/reaction",
	"GET /api/v1/posts/:id/reactions",
	"GET /api/v1/posts/:id/votes",
	"PUT /api/v1/wall-posts/:id/reaction",
	"DELETE /api/v1/wall-posts/:id/reaction",
	"GET /api/v1/wall-posts/:id/reactions",
	"GET /api/v1/wall-posts/:id/votes",
	"GET /api/v1/wall-comments/:id/votes",
	"GET /api/v1/user/reaction-settings",
	"PUT /api/v1/user/reaction-settings",
	"POST /api/v1/history",
	"GET /api/v1/history",
	"DELETE /api/v1/history",
	"POST /api/v1/favorites",
	"GET /api/v1/favorites",
	"GET /api/v1/favorites/ids",
	"DELETE /api/v1/favorites/:itemType/:itemId",
	"POST /api/v1/feed/feedback",
	"POST /api/v1/profiles/:id/view",
	"GET /api/v1/wrapped",
	"GET /api/v1/sidebar_tabs",
	"POST /api/v1/sidebar_tabs",
	"PUT /api/v1/sidebar_tabs/:id",
	"DELETE /api/v1/sidebar_tabs/:id",
	"GET /api/v1/user/settings",
	"PUT /api/v1/user/settings",
	"GET /api/v1/notifications",
	"GET /api/v1/notifications/:id",
	"PUT /api/v1/notifications/:id/read",
	"PUT /api/v1/notifications/read-all",
	"GET /api/v1/notifications/unread-count",
	"POST /api/v1/push/subscribe",
	"DELETE /api/v1/push/subscribe",
	"GET /api/v1/push/preferences",
	"PUT /api/v1/push/preferences",
	"POST /api/v1/gifts/send",
	"POST /api/v1/translations",
	"POST /api/v1/translations/:id/vote",
	"DELETE /api/v1/translations/:id",
	"GET /api/v1/user/drops",
	"GET /api/v1/drops/history",
	"GET /api/v1/drops/wallet",
	"POST /api/v1/drops/transfer",
	"GET /api/v1/drops/users/search",
	"GET /api/v1/drops/bot-payments/:id",
	"POST /api/v1/drops/bot-payments/:id/confirm",
	"POST /api/v1/drops/bot-payments/:id/decline",
	"GET /api/v1/admin/gifts",
	"POST /api/v1/admin/gifts",
	"PUT /api/v1/admin/gifts/:id",
	"DELETE /api/v1/admin/gifts/:id",
	"GET /api/v1/admin/gifts/:id/layers",
	"POST /api/v1/admin/gifts/:id/layers",
	"PUT /api/v1/admin/gifts/:id/layers/:layerId",
	"PUT /api/v1/admin/gifts/:id/layers/:layerId/chance",
	"DELETE /api/v1/admin/gifts/:id/layers/:layerId",
	"PUT /api/v1/gifts/:giftRecordID/pin",
	"PUT /api/v1/gifts/:giftRecordID/nickname",
	"POST /api/v1/gifts/:giftRecordID/upgrade",
	"GET /api/v1/messenger/unread-count",
	"GET /api/v1/messenger/conversations",
	"GET /api/v1/messenger/conversations/:id/messages",
	"GET /api/v1/messenger/conversations/:id/messages/search",
	"GET /api/v1/messenger/conversations/:id/pins",
	"GET /api/v1/messenger/conversations/:id/bot",
	"GET /api/v1/messenger/conversations/:id/receipts",
	"GET /api/v1/messenger/conversations/:id/attachments",
	"GET /api/v1/messenger/blocks",
	"GET /api/v1/messenger/keys",
	"GET /api/v1/messenger/notes-key",
	"GET /api/v1/messenger/users/:userId/keys",
	"POST /api/v1/messenger/blocks/:userId",
	"POST /api/v1/messenger/conversations",
	"POST /api/v1/messenger/notes",
	"POST /api/v1/messenger/conversations/:id/messages",
	"POST /api/v1/messenger/conversations/:id/messages/forward",
	"DELETE /api/v1/messenger/conversations/:id",
	"DELETE /api/v1/messenger/conversations/:id/messages",
	"PUT /api/v1/messenger/conversations/:id/messages/:msgId",
	"PUT /api/v1/messenger/conversations/:id/messages/:msgId/notes-meta",
	"DELETE /api/v1/messenger/conversations/:id/messages/:msgId",
	"POST /api/v1/messenger/conversations/:id/messages/:msgId/reactions",
	"POST /api/v1/messenger/conversations/:id/messages/:msgId/voice-listened",
	"POST /api/v1/messenger/conversations/:id/read",
	"POST /api/v1/messenger/conversations/:id/delivered",
	"POST /api/v1/messenger/conversations/:id/pin",
	"POST /api/v1/messenger/conversations/:id/bot-callback",
	"POST /api/v1/messenger/conversations/:id/bot-draft/stop",
	"POST /api/v1/messenger/conversations/:id/inline-result",
	"POST /api/v1/messenger/conversations/:id/webapp/launch",
	"POST /api/v1/messenger/conversations/:id/webapp/refresh",
	"POST /api/v1/messenger/conversations/:id/webapp/data",
	"POST /api/v1/messenger/conversations/:id/webapp/storage",
	"POST /api/v1/messenger/inline-query",
	"PUT /api/v1/messenger/conversations/:id/mute",
	"PUT /api/v1/messenger/conversations/:id/pin-chat",
	"DELETE /api/v1/messenger/conversations/:id/leave",
	"POST /api/v1/messenger/conversations/:id/encryption",
	"PUT /api/v1/messenger/keys",
	"DELETE /api/v1/messenger/keys/:deviceId",
	"PUT /api/v1/messenger/notes-key",
	"DELETE /api/v1/messenger/blocks/:userId",
	"POST /api/v1/messenger/groups",
	"PUT /api/v1/messenger/groups/:id",
	"POST /api/v1/messenger/groups/:id/members",
	"DELETE /api/v1/messenger/groups/:id/members/:userId",
	"GET /api/v1/messenger/groups/:id/members",

	// GomoSub text channels (chat)
	"GET /api/v1/gomosubchat/channels/:id/messages",
	"POST /api/v1/gomosubchat/channels/:id/messages",
	"PUT /api/v1/gomosubchat/channels/:id/messages/:msgId",
	"DELETE /api/v1/gomosubchat/channels/:id/messages/:msgId",

	// Stories
	"GET /api/v1/stories/rail",
	"GET /api/v1/stories/close-friends",
	"GET /api/v1/stories/user/:userId",
	"GET /api/v1/stories/board/:boardId",
	"GET /api/v1/stories/:id",
	"GET /api/v1/stories/:id/viewers",
	"POST /api/v1/stories",
	"PUT /api/v1/stories/close-friends",
	"PUT /api/v1/stories/:id",
	"DELETE /api/v1/stories/:id",
	"POST /api/v1/stories/:id/view",
	"PUT /api/v1/stories/:id/reaction",
	"DELETE /api/v1/stories/:id/reaction",

	// Content moderation
	// Support tickets
	"POST /api/v1/tickets",
	"GET /api/v1/tickets",
	"GET /api/v1/tickets/:id",
	"POST /api/v1/tickets/:id/messages",
	"POST /api/v1/tickets/:id/close",
	"POST /api/v1/tickets/:id/reopen",
	"GET /api/v1/moderation/counters",
	"GET /api/v1/moderation/tickets",
	"POST /api/v1/moderation/reports",
	"GET /api/v1/moderation/reports",
	"GET /api/v1/moderation/reports/:id",
	"GET /api/v1/moderation/feed-stats",
	"GET /api/v1/moderation/tags/pending",
	"POST /api/v1/moderation/tags/:id/approve",
	"POST /api/v1/moderation/tags/:id/reject",
	"POST /api/v1/moderation/tags/:id/merge",
	"GET /api/v1/moderation/stats",
	"GET /api/v1/moderation/actions",
	"GET /api/v1/moderation/actions/:id",
	"GET /api/v1/moderation/staff",
	"POST /api/v1/moderation/staff",
	"DELETE /api/v1/moderation/staff/:userId/:role",
	"POST /api/v1/moderation/appeals",
	"GET /api/v1/moderation/appeals",
	"GET /api/v1/moderation/appeals/mine",
	"GET /api/v1/moderation/sanctions/mine",
	"POST /api/v1/moderation/appeals/:id/accept",
	"POST /api/v1/moderation/appeals/:id/reject",
	"POST /api/v1/moderation/reports/:id/resolve",
	"POST /api/v1/moderation/reports/:id/reject",
	"POST /api/v1/moderation/targets/:targetType/:targetId/resolve",
	"DELETE /api/v1/moderation/posts/:postId",
	"GET /api/v1/moderation/users/:id",
	"GET /api/v1/moderation/users/:id/activity",
	"POST /api/v1/moderation/users/:id/notes",
	"DELETE /api/v1/moderation/users/:id/notes/:noteId",
	"POST /api/v1/moderation/users/:id/sanctions",
	"DELETE /api/v1/moderation/users/:id/sanctions/:sanctionId",
	"PATCH /api/v1/moderation/users/:id/profile",
	"GET /api/v1/admin/tags",
	"PATCH /api/v1/admin/tags/:id",
	"POST /api/v1/admin/tags/:id/alias",
	"POST /api/v1/admin/tags/:id/unlink",
	"POST /api/v1/admin/tags/:id/block",
	"POST /api/v1/admin/tags/:id/unblock",

	"GET /api/v1/follows/followers",
	"GET /api/v1/follows/following",
	"GET /api/v1/friends",
	"GET /api/v1/friends/counts",
	"GET /api/v1/friends/subscribers",
	"GET /api/v1/friends/subscriptions",
	"POST /api/v1/follows",
	"DELETE /api/v1/follows/:userId",
	"GET /api/v1/follows/status/:userId",
	"GET /api/v1/friends/requests",
	"POST /api/v1/friends/requests",
	"POST /api/v1/friends/requests/:id/accept",
	"POST /api/v1/friends/requests/:id/reject",
	"DELETE /api/v1/friends/requests/:id",
	"DELETE /api/v1/friends/:userId",
	"GET /api/v1/friends/status/:userId",
	"POST /api/v1/friends/subscribe",
	"DELETE /api/v1/friends/subscribe/:userId",
	"GET /api/v1/my-emoji-packs",
	"GET /api/v1/my-emoji-subscriptions",
	"GET /api/v1/my-sticker-packs",
	"GET /api/v1/my-sticker-subscriptions",

	// RPC
	"GET /api/rpc/get_post_likes_count",
	"GET /api/rpc/get_thread_likes_count",
	"GET /api/rpc/get_recent_post_likers",
	"GET /api/rpc/get_recent_thread_likers",
	"GET /api/rpc/get_post_likes_batch",
	"GET /api/rpc/get_thread_votes_batch",
	"GET /api/rpc/get_wall_post_votes_batch",
	"GET /api/rpc/get_post_votes_batch",
	"GET /api/rpc/get_wall_comment_votes_batch",
	"POST /api/rpc/resolve_emojis",
	"GET /api/rpc/has_user_liked_post",
	"GET /api/rpc/has_user_liked_thread",
	"GET /api/rpc/get_user_likes_given_count",
	"GET /api/rpc/get_user_likes_received_count",
	"GET /api/rpc/get_user_thread_likes_given_count",
	"GET /api/rpc/get_user_thread_likes_received_count",
	"GET /api/rpc/get_user_post_likes_received_timestamps",
	"GET /api/rpc/get_user_thread_likes_received_timestamps",
	"GET /api/rpc/get_user_thread_reply_timestamps",
	"GET /api/rpc/toggle_wall_post_pin",
	"POST /api/rpc/get_avatar_history",
	"GET /api/rpc/gomosubs_directory",
	"POST /api/rpc/record_wall_views",
	"POST /api/rpc/record_thread_views",
	"POST /api/rpc/record_feed_events",
	"POST /api/rpc/delete_avatar_from_history",
	"POST /api/rpc/create_gomosub",
	"GET /api/rpc/get_gomosub_channel_activity",
	"GET /api/rpc/get_board_user_permissions",
	"POST /api/rpc/gomosub_kick",
	"POST /api/rpc/gomosub_ban",
	"POST /api/rpc/gomosub_unban",
	"POST /api/rpc/gomosub_timeout",
	"POST /api/rpc/gomosub_untimeout",
	"GET /api/rpc/gomosub_bans",
	"GET /api/rpc/gomosub_members",
	"GET /api/rpc/gomosub_audit_log",
	"POST /api/rpc/create_thread",
	"POST /api/rpc/create_post",

	// Federation
	"GET /federation/users/:identifier",
	"GET /federation/gomosubs/:slug",
	"GET /federation/servers",

	// Storage
	"GET /storage/v1/object/:bucket/*key",
	"POST /storage/v1/upload",
	"DELETE /storage/v1/object/:bucket/*key",

	// Social previews (Open Graph)
	"GET /og/wall/*key",

	// OAuth 2.0 / OIDC
	"GET /oauth/authorize",
	"POST /oauth/token",
	"POST /oauth/revoke",
	"POST /oauth/introspect",
	"GET /oauth/userinfo",
	"GET /oauth/app-info",
	"GET /.well-known/openid-configuration",
	"GET /.well-known/jwks.json",

	// Dev dashboard + developer panel
	"GET /api/v1/dev-dashboard/config",
	"GET /api/v1/developer/apps",
	"POST /api/v1/developer/apps",
	"GET /api/v1/developer/apps/:id",
	"PUT /api/v1/developer/apps/:id",
	"DELETE /api/v1/developer/apps/:id",
	"POST /api/v1/developer/apps/:id/regenerate-secret",
	"GET /api/v1/developer/apps/:id/tokens",
	"POST /api/v1/developer/apps/:id/revoke-user-tokens",

	// Bots
	"GET /api/v1/bots",
	"POST /api/v1/bots",
	"GET /api/v1/bots/:id",
	"PUT /api/v1/bots/:id",
	"DELETE /api/v1/bots/:id",
	"POST /api/v1/bots/:id/toggle",
	"POST /api/v1/bots/:id/regenerate-token",

	// Bot API
	"GET /api/v1/bot/file/:file_id",
	"GET /api/v1/bot/:method",
	"POST /api/v1/bot/:method",

	// WitchHutBot management API
	"GET /api/v1/witchhut/bots",
	"POST /api/v1/witchhut/bots",
	"GET /api/v1/witchhut/bots/:id",
	"PUT /api/v1/witchhut/bots/:id",
	"DELETE /api/v1/witchhut/bots/:id",
	"POST /api/v1/witchhut/bots/:id/toggle",
	"POST /api/v1/witchhut/bots/:id/regenerate-token",
	"PUT /api/v1/witchhut/bots/:id/commands",
	"PUT /api/v1/witchhut/bots/:id/menu-button",
	"PUT /api/v1/witchhut/bots/:id/webapp-domains",
	"POST /api/v1/witchhut/bots/:id/avatar",

	// Integrations
	"GET /api/v1/integrations/spotify/now-playing/:user_id",
	"GET /api/v1/integrations/spotify/callback",
	"GET /api/v1/integrations/spotify/auth-url",
	"GET /api/v1/integrations/spotify/status",
	"GET /api/v1/integrations/spotify/me/state",
	"DELETE /api/v1/integrations/spotify/disconnect",

	// Wrapped

	// Tag admin

	// Moderation profile patch
}

func TestSetupRoutes_RegistersAllEndpoints(t *testing.T) {
	router := newTestRouter(t, false)

	expected := make(map[string]bool, len(expectedRoutes))
	for _, want := range expectedRoutes {
		expected[want] = true
	}
	registered := make(map[string]bool, len(router.Routes()))
	var missing, extra []string
	for _, r := range router.Routes() {
		key := r.Method + " " + r.Path
		registered[key] = true
		if !expected[key] {
			extra = append(extra, key)
		}
	}
	for _, want := range expectedRoutes {
		if !registered[want] {
			missing = append(missing, want)
		}
	}

	if len(missing) > 0 {
		t.Errorf("missing routes (%d):\n  %s", len(missing), joinKeys(missing))
	}
	if len(extra) > 0 {
		t.Errorf("unexpected routes (%d):\n  %s", len(extra), joinKeys(extra))
	}
	if len(registered) != len(expectedRoutes) {
		t.Errorf("route count mismatch: got %d registered, expected %d", len(registered), len(expectedRoutes))
	}
}

func joinKeys(keys []string) string {
	out := ""
	for i, k := range keys {
		if i > 0 {
			out += "\n  "
		}
		out += k
	}
	return out
}

// The /og/wall/*key image proxy must carry the per-IP limiter: the first
// request passes, the second from the same IP gets 429 once the (env-tuned)
// budget is exhausted. Locking this in guards against someone accidentally
// dropping the middleware from the route.
func TestSetupRoutes_OGWallImageRateLimited(t *testing.T) {
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { rdb.Close() })
	t.Setenv("OG_IMAGE_RATE_LIMIT_PER_MIN", "1")

	router := newTestRouterWithRedis(t, false, rdb)

	// First request passes the limiter (storageHandler is nil in tests, so the
	// handler itself 404s — but crucially not with 429).
	req1 := httptest.NewRequest(http.MethodGet, "/og/wall/u1/img.webp", nil)
	rec1 := httptest.NewRecorder()
	router.ServeHTTP(rec1, req1)
	if rec1.Code == http.StatusTooManyRequests {
		t.Fatal("first request must pass the limiter")
	}

	// Second request from the same IP exhausts the budget → 429.
	req2 := httptest.NewRequest(http.MethodGet, "/og/wall/u1/img.webp", nil)
	rec2 := httptest.NewRecorder()
	router.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after the budget is exhausted, got %d", rec2.Code)
	}
}

// The public /api/rpc surface (likes batch, recent likers, emoji resolve,
// avatar history) is reachable by anonymous callers, so it must carry its own
// per-IP rate limiter with a stricter budget than the generic REST surface.
// Locking this in guards against someone accidentally dropping the middleware
// from the group: the first request passes, the second from the same IP gets
// 429 once the (env-tuned) budget is exhausted.
func TestSetupRoutes_PublicRPCRateLimitedForGuests(t *testing.T) {
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { rdb.Close() })
	t.Setenv("RPC_RATE_LIMIT_PER_IP", "1")

	router := newTestRouterWithRedis(t, false, rdb)

	// First request passes the limiter (the handler needs a DB the sqlmock
	// does not answer, so it may error — but crucially not with 429).
	req1 := httptest.NewRequest(http.MethodGet, "/api/rpc/get_post_likes_count?post_uuid=00000000-0000-0000-0000-000000000000", nil)
	rec1 := httptest.NewRecorder()
	router.ServeHTTP(rec1, req1)
	if rec1.Code == http.StatusTooManyRequests {
		t.Fatal("first request must pass the limiter")
	}

	// Second request from the same IP exhausts the guest budget → 429.
	req2 := httptest.NewRequest(http.MethodGet, "/api/rpc/get_post_likes_count?post_uuid=00000000-0000-0000-0000-000000000000", nil)
	rec2 := httptest.NewRecorder()
	router.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after the guest RPC budget is exhausted, got %d", rec2.Code)
	}
}

// /api/v1/audio/metadata is a disk-touching parse (multipart spool + temp
// file), so it must be authenticated AND carry its own per-user rate limiter.
// Regression guards: an anonymous POST gets 401, and once the (env-tuned)
// per-user budget is exhausted an authenticated caller gets 429. Locking this
// in protects against someone accidentally dropping the auth or limiter
// middleware from the route.
func TestSetupRoutes_AudioMetadataAuthenticatedAndRateLimited(t *testing.T) {
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { rdb.Close() })
	t.Setenv("AUDIO_RATE_LIMIT_PER_MIN", "1")

	router := newTestRouterWithRedis(t, false, rdb)

	// Anonymous request → auth middleware rejects before the handler.
	anonReq := httptest.NewRequest(http.MethodPost, "/api/v1/audio/metadata", nil)
	anonRec := httptest.NewRecorder()
	router.ServeHTTP(anonRec, anonReq)
	if anonRec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous POST /audio/metadata: expected 401, got %d", anonRec.Code)
	}

	// Authenticated request passes the limiter (the handler itself 400s on an
	// empty body — but crucially not with 401 or 429).
	token, err := auth.NewAuthService().GenerateToken("user-1", "alice", "gomo6.wtf")
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	req1 := httptest.NewRequest(http.MethodPost, "/api/v1/audio/metadata", nil)
	req1.Header.Set("Authorization", "Bearer "+token)
	rec1 := httptest.NewRecorder()
	router.ServeHTTP(rec1, req1)
	if rec1.Code == http.StatusUnauthorized || rec1.Code == http.StatusTooManyRequests {
		t.Fatalf("first authenticated request must pass auth+limiter, got %d (body: %s)", rec1.Code, rec1.Body.String())
	}

	// Second request from the same user exhausts the budget → 429.
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/audio/metadata", nil)
	req2.Header.Set("Authorization", "Bearer "+token)
	rec2 := httptest.NewRecorder()
	router.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 after the audio budget is exhausted, got %d", rec2.Code)
	}
}

func TestSetupRoutes_NoWebSocketWithoutHub(t *testing.T) {
	router := newTestRouter(t, false)
	for _, path := range []string{"/ws", "/ws/stats"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Errorf("GET %s without hub: expected 404, got %d", path, rec.Code)
		}
	}
}

func TestSetupRoutes_WebSocketRoutesWithHub(t *testing.T) {
	router := newTestRouter(t, true)

	// /ws is registered — a plain GET without upgrade headers must not 404.
	req := httptest.NewRequest(http.MethodGet, "/ws", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code == http.StatusNotFound {
		t.Fatal("GET /ws with hub: expected a registered handler, got 404")
	}

	// /ws/stats is admin-gated → 401 without credentials.
	req = httptest.NewRequest(http.MethodGet, "/ws/stats", nil)
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("GET /ws/stats without auth: expected 401, got %d", rec.Code)
	}
}

func TestSetupRoutes_SmokeRequests(t *testing.T) {
	router := newTestRouter(t, false)

	cases := []struct {
		name       string
		method     string
		path       string
		wantCode   int
		notAllowed bool // when set, asserts the code is NOT 404 (route dispatches)
	}{
		{name: "ready", method: http.MethodGet, path: "/ready", wantCode: http.StatusOK},
		{name: "oidc config", method: http.MethodGet, path: "/.well-known/openid-configuration", wantCode: http.StatusOK},
		{name: "jwks", method: http.MethodGet, path: "/.well-known/jwks.json", wantCode: http.StatusOK},
		{name: "dev dashboard config", method: http.MethodGet, path: "/api/v1/dev-dashboard/config", wantCode: http.StatusOK},
		{name: "gamification catalog", method: http.MethodGet, path: "/api/v1/gamification/catalog", wantCode: http.StatusOK},
		{name: "gamification chest start dispatches", method: http.MethodPost, path: "/api/v1/gamification/chests/start", notAllowed: true},
		{name: "gamification chest tap dispatches", method: http.MethodPost, path: "/api/v1/gamification/chests/tap", notAllowed: true},
		{name: "test-auth requires auth", method: http.MethodGet, path: "/api/v1/test-auth", wantCode: http.StatusUnauthorized},
		{name: "audio metadata requires auth", method: http.MethodPost, path: "/api/v1/audio/metadata", wantCode: http.StatusUnauthorized},
		{name: "me requires auth", method: http.MethodGet, path: "/api/v1/auth/me", wantCode: http.StatusUnauthorized},
		{name: "sessions requires auth", method: http.MethodGet, path: "/api/v1/auth/sessions", wantCode: http.StatusUnauthorized},
		{name: "bots requires auth", method: http.MethodGet, path: "/api/v1/bots", wantCode: http.StatusUnauthorized},
		{name: "developer apps requires auth", method: http.MethodGet, path: "/api/v1/developer/apps", wantCode: http.StatusUnauthorized},
		{name: "rpc requires auth", method: http.MethodGet, path: "/api/rpc/has_user_liked_post", wantCode: http.StatusUnauthorized},
		{name: "federation user stub", method: http.MethodGet, path: "/federation/users/alice@example.com", wantCode: http.StatusNotImplemented},
		{name: "federation gomosub stub", method: http.MethodGet, path: "/federation/gomosubs/my-sub", wantCode: http.StatusNotImplemented},
		{name: "federation servers stub", method: http.MethodGet, path: "/federation/servers", wantCode: http.StatusNotImplemented},
		{name: "storage without S3", method: http.MethodGet, path: "/storage/v1/object/public/photo.png", wantCode: http.StatusNotImplemented},
		{name: "unknown route", method: http.MethodGet, path: "/api/v1/definitely-not-a-route", wantCode: http.StatusNotFound},
		// No Redis in this smoke setup: the strict pre-auth limiter fails
		// CLOSED with 503 instead of letting the request through.
		{name: "register dispatches", method: http.MethodPost, path: "/api/v1/auth/register", wantCode: http.StatusServiceUnavailable},
		{name: "oauth authorize redirects", method: http.MethodGet, path: "/oauth/authorize?response_type=code&client_id=x&redirect_uri=http://localhost/cb", wantCode: http.StatusTemporaryRedirect},
		{name: "public profiles dispatches", method: http.MethodGet, path: "/api/v1/profiles", notAllowed: true},
		{name: "public boards dispatches", method: http.MethodGet, path: "/api/v1/boards", notAllowed: true},
		{name: "public posts dispatches", method: http.MethodGet, path: "/api/v1/posts", notAllowed: true},
		{name: "user privacy flags dispatches", method: http.MethodGet, path: "/api/v1/users/11111111-1111-1111-1111-111111111111/privacy", notAllowed: true},
		{name: "messenger routes dispatches", method: http.MethodGet, path: "/api/v1/messenger/conversations", notAllowed: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if tc.notAllowed {
				if rec.Code == http.StatusNotFound {
					t.Errorf("%s %s: expected the route to dispatch, got 404", tc.method, tc.path)
				}
				return
			}
			if rec.Code != tc.wantCode {
				t.Errorf("%s %s: expected %d, got %d (body: %s)", tc.method, tc.path, tc.wantCode, rec.Code, rec.Body.String())
			}
		})
	}
}

// ─── adminOnlyMiddleware ─────────────────────────────────────────────────────

func TestAdminOnlyMiddleware_NoClaims(t *testing.T) {
	router := gin.New()
	router.GET("/test", adminOnlyMiddleware(nil), func(c *gin.Context) { c.Status(http.StatusOK) })

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without claims, got %d", rec.Code)
	}
}

func TestAdminOnlyMiddleware_InvalidClaimsType(t *testing.T) {
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("claims", "not-a-claims"); c.Next() })
	router.GET("/test", adminOnlyMiddleware(nil), func(c *gin.Context) { c.Status(http.StatusOK) })

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for invalid claims, got %d", rec.Code)
	}
}

func TestAdminOnlyMiddleware_NonAdmin(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	mock.ExpectQuery(`SELECT EXISTS \(SELECT 1 FROM user_roles WHERE user_id = \$1 AND role = 'admin'\)`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))

	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("claims", &auth.Claims{UserID: "u1"}); c.Next() })
	router.GET("/test", adminOnlyMiddleware(db), func(c *gin.Context) { c.Status(http.StatusOK) })

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for a non-admin, got %d", rec.Code)
	}
}

func TestAdminOnlyMiddleware_Admin(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	mock.ExpectQuery(`SELECT EXISTS \(SELECT 1 FROM user_roles WHERE user_id = \$1 AND role = 'admin'\)`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(1))

	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("claims", &auth.Claims{UserID: "u1"}); c.Next() })
	router.GET("/test", adminOnlyMiddleware(db), func(c *gin.Context) { c.Status(http.StatusOK) })

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for an admin, got %d", rec.Code)
	}
}

func TestAdminOnlyMiddleware_DBErrorFailsClosed(t *testing.T) {
	db, _, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	// No expectation → the query fails → must fail closed (403).

	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("claims", &auth.Claims{UserID: "u1"}); c.Next() })
	router.GET("/test", adminOnlyMiddleware(db), func(c *gin.Context) { c.Status(http.StatusOK) })

	req := httptest.NewRequest(http.MethodGet, "/test", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on DB error, got %d", rec.Code)
	}
}
