package routes

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/achievements"
	"github.com/gomo6/backend/internal/activity"
	"github.com/gomo6/backend/internal/activitypass"
	"github.com/gomo6/backend/internal/api/handlers"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/authz"
	"github.com/gomo6/backend/internal/botapi"
	"github.com/gomo6/backend/internal/bots"

	"github.com/gomo6/backend/internal/config"
	"github.com/gomo6/backend/internal/crudengine"
	"github.com/gomo6/backend/internal/database"
	"github.com/gomo6/backend/internal/drops"
	"github.com/gomo6/backend/internal/gifts"
	"github.com/gomo6/backend/internal/gomosubchat"
	"github.com/gomo6/backend/internal/linkpreview"
	"github.com/gomo6/backend/internal/logsafe"
	"github.com/gomo6/backend/internal/messenger"
	"github.com/gomo6/backend/internal/middleware"
	"github.com/gomo6/backend/internal/moderation"
	"github.com/gomo6/backend/internal/notifications"
	"github.com/gomo6/backend/internal/oauth"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/gomo6/backend/internal/push"
	"github.com/gomo6/backend/internal/rpc"
	"github.com/gomo6/backend/internal/search"
	"github.com/gomo6/backend/internal/socialpreview"
	stor "github.com/gomo6/backend/internal/storage"
	storageHandlers "github.com/gomo6/backend/internal/storage/handlers"
	"github.com/gomo6/backend/internal/stories"
	"github.com/gomo6/backend/internal/storyaccess"
	"github.com/gomo6/backend/internal/tickets"
	"github.com/gomo6/backend/internal/translations"
	"github.com/gomo6/backend/internal/wall"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/redis/go-redis/v9"
)

func SetupRoutes(router *gin.Engine, db *sql.DB, redis *redis.Client, wsHub *websocket.Hub) {
	// The request pool may connect as the least-privilege NOSUPERUSER
	// NOBYPASSRLS role. Server-side lookups/background jobs/bot bridge use a
	// separate privileged pool when MIGRATION_DATABASE_URL/SYSTEM_DATABASE_URL
	// is configured; otherwise they share the request pool (dev/tests).
	systemDB := db
	systemURL := strings.TrimSpace(os.Getenv("SYSTEM_DATABASE_URL"))
	if systemURL == "" {
		systemURL = strings.TrimSpace(os.Getenv("MIGRATION_DATABASE_URL"))
	}
	if systemURL != "" && systemURL != strings.TrimSpace(os.Getenv("DATABASE_URL")) {
		if sdb, err := database.OpenPool(systemURL); err == nil {
			systemDB = sdb
			log.Printf("[Routes] privileged system DB pool enabled")
		} else {
			log.Printf("[Routes] WARNING: system DB pool unavailable (%v); falling back to request pool", err)
		}
	}
	// Lightweight per-route request/latency/error metrics for every handler
	// registered below (admin-only at GET /api/v1/metrics).
	router.Use(middleware.MetricsMiddleware())

	// Search (Meilisearch): one engine service plus a best-effort indexer that
	// mirrors writes into it. Both are optional — an empty MEILISEARCH_URL
	// disables search and leaves the PostgreSQL full-text fallback in charge.
	// Index data is disposable; cmd/reindex rebuilds it from Postgres.
	indexPrefix := os.Getenv("MEILISEARCH_INDEX_PREFIX")
	if indexPrefix == "" {
		indexPrefix = config.DefaultMeilisearchIndexPrefix
	}
	searchService := search.New(search.Config{
		URL:         os.Getenv("MEILISEARCH_URL"),
		MasterKey:   os.Getenv("MEILI_MASTER_KEY"),
		IndexPrefix: indexPrefix,
	})
	searchIndexer := search.NewIndexer(db, searchService)

	// Readiness check (registered after all initialization is complete)
	// Docker healthcheck uses /health (registered in main.go BEFORE heavy init)
	// This /ready endpoint confirms the full stack is operational. Search is
	// reported but never fails readiness: the PostgreSQL fallback keeps the API
	// working while the engine is absent or empty.
	router.GET("/ready", func(c *gin.Context) {
		c.JSON(200, gin.H{
			"status":    "ok",
			"websocket": wsHub != nil,
			"search":    searchService.Enabled(),
		})
	})

	// Serve OpenAPI/Swagger JSON for API documentation
	router.GET("/api/v1/docs/json", func(c *gin.Context) {
		c.Header("Cache-Control", "public, max-age=3600")
		c.File("./docs/swagger.json")
	})

	// Initialize handlers
	authHandler := handlers.NewAuthHandler(db)
	authHandler.SetSearchIndexer(searchIndexer)
	// Initialize auth service
	authService := auth.NewAuthService()
	authService.SetRedis(redis) // enables token blacklist + refresh tokens

	// Set Redis on auth handler for lockout + token blacklist
	authHandler.SetRedis(redis)

	// Initialize OAuth service and handlers
	oauthService := oauth.NewOAuthService(db, authService)

	// The dev dashboard logs in through our own OAuth (PKCE public client) and
	// uses the issued OAuth access token as a Bearer credential for the REST
	// API. Token-type separation rejects oauth_access tokens as session tokens
	// by default; bridge ONLY the allow-listed first-party dev-dashboard client
	// (checked against the DB-backed token/revocation validator).
	devDashboardClientID := os.Getenv("DEV_DASHBOARD_CLIENT_ID")
	if devDashboardClientID == "" {
		devDashboardClientID = "dev_dashboard"
	}
	authService.SetOAuthTokenValidator(func(tokenString string) (*auth.Claims, error) {
		oauthClaims, err := oauthService.ValidateAccessToken(tokenString)
		if err != nil {
			return nil, err
		}
		if oauthClaims.ClientID != devDashboardClientID {
			return nil, fmt.Errorf("oauth token client is not allowed as a REST session")
		}
		return &auth.Claims{
			UserID:           oauthClaims.UserID,
			Username:         oauthClaims.Username,
			Domain:           "oauth",
			TokenType:        auth.TokenTypeOAuthAccess,
			RegisteredClaims: oauthClaims.RegisteredClaims,
		}, nil
	})

	// Seed dev-dashboard OAuth app (public client with PKCE)
	// This ensures the dev-dashboard can authenticate via OAuth
	handlers.SeedDevDashboardApp(db)

	oauthHandler := handlers.NewOAuthHandler(db, oauthService, authService)
	devHandler := handlers.NewDeveloperHandler(db, oauthService)
	devDashboardHandler := handlers.NewDevDashboardHandler(db, oauthService)

	// Initialize rate limiters (Redis-backed for distributed deployment)
	authRateLimiter := middleware.NewAuthRateLimiter(redis, 100, time.Minute) // 100 req/min for auth/me
	// Pre-auth limiters are fail-CLOSED (strict): without Redis there is no
	// distributed budget, and silently allowing unlimited password/TOTP
	// guesses is worse than a 503. Keyed by IP by the middleware (no claims).
	loginRateLimiter := middleware.NewStrictAuthRateLimiterWithPrefix("login", redis, 10, time.Minute)              // 10/min per IP for login (anti brute-force)
	registerRateLimiter := middleware.NewStrictAuthRateLimiterWithPrefix("register", redis, 5, time.Minute)         // 5/min per IP for register (anti abuse)
	verify2FARateLimiter := middleware.NewStrictAuthRateLimiterWithPrefix("verify2fa", redis, 20, time.Minute)      // 20/min per IP for the 2FA step
	webauthnLoginLimiter := middleware.NewStrictAuthRateLimiterWithPrefix("webauthn_login", redis, 20, time.Minute) // 20/min per IP for passkey login
	oauthRateLimiter := middleware.NewOAuthRateLimiter(20, 10, time.Minute)                                         // 20/min token, 10/min revoke
	// Audio metadata extraction is a disk-touching parse (multipart spool + temp
	// file), so it gets its own per-user budget on top of auth — the frontend
	// calls it once per audio attachment only when client-side parsing fails.
	// Tunable via AUDIO_RATE_LIMIT_PER_MIN (default 30) without a rebuild.
	audioRateLimiter := middleware.NewAuthRateLimiterWithPrefix("audio", redis, ogEnvLimit("AUDIO_RATE_LIMIT_PER_MIN", 30), time.Minute)
	// Generic REST rate limiting: authenticated requests get a per-user budget
	// (900/min by default), anonymous requests share a per-IP bucket (300/min).
	// Both are tunable via RATE_LIMIT_PER_USER / RATE_LIMIT_PER_IP env vars.
	globalRateLimiter := middleware.NewGlobalRateLimiterFromEnv(redis, time.Minute)
	// Report filing has its own tighter budget (10/min per user) so a flood of
	// reports cannot become a moderation queue DoS — env-tunable via
	// MODERATION_REPORT_RATE_LIMIT_PER_MIN without a rebuild.
	moderationReportLimiter := middleware.NewAuthRateLimiterWithPrefix("moderation_report", redis,
		ogEnvLimit("MODERATION_REPORT_RATE_LIMIT_PER_MIN", 10), time.Minute)
	// Support tickets: per-user budget for creating a ticket / posting a
	// message, tunable via SUPPORT_TICKET_RATE_LIMIT_PER_MIN.
	supportTicketLimiter := middleware.NewAuthRateLimiterWithPrefix("support_ticket", redis,
		ogEnvLimit("SUPPORT_TICKET_RATE_LIMIT_PER_MIN", 20), time.Minute)
	// Upload limits: per-user request rate + hourly byte quota. Redis-backed so
	// the budget holds across instances and /storage/v1/upload cannot be used to
	// exhaust object storage.
	uploadRateLimiter := middleware.NewUploadRateLimiter(
		redis,
		middleware.DefaultUploadsPerMinute,
		middleware.DefaultUploadBytesPerHour,
	)

	// Initialize WebAuthn handler for passkey support (Redis-backed sessions)
	webauthnHandler := handlers.NewWebAuthnHandler(db, redis, authService)

	// Initialize WebSocket handler if hub is provided
	var wsHandler *websocket.Handler
	if wsHub != nil {
		wsHandler = websocket.NewHandler(wsHub, authService)
	}
	boardsHandler := handlers.NewBoardsHandler(db)
	boardsHandler.SetRedis(redis)
	boardsHandler.SetAuthService(authService)
	boardsHandler.SetSearchIndexer(searchIndexer)
	boardsHandler.SetWebSocketHub(wsHub)
	threadsHandler := handlers.NewThreadsHandler(db)
	threadsHandler.SetRedis(redis)
	threadsHandler.SetAuthService(authService)
	threadsHandler.SetSearchIndexer(searchIndexer)
	tagsHandler := handlers.NewTagsHandler(db)
	tagsHandler.SetRedis(redis)
	tagsHandler.SetSearchIndexer(searchIndexer)
	postsHandler := handlers.NewPostsHandler(db)
	postsHandler.SetRedis(redis)
	postsHandler.SetSearchIndexer(searchIndexer)
	// Initialize the achievements engine (must be before handlers that use it).
	// The catalog lives in Go code; the DB table is only a synced mirror.
	achCatalog, err := achievements.Default()
	if err != nil {
		log.Fatalf("achievements: invalid catalog: %v", err)
	}
	achEngine := achievements.New(db, achCatalog)

	// Activity ledger: an append-only, content-free action log for moderation
	// ("what did user X do") and honest time-series. The achievements engine
	// records every content action it handles (they all emit one), through a
	// bounded background pool — so this adds no request latency and degrades by
	// dropping (counted in the bg metrics) rather than piling up. Partition
	// maintenance runs at startup and every 6h, so no pg_cron is needed.
	activityRecorder := activity.New(db)
	achEngine.SetActivityRecorder(activityRecorder)
	// Activity Pass: XP is derived from the activity ledger (sink on each
	// committed event) and from daily quest claims (engine pass sink). The
	// first boot of a season replays the season's history once.
	passService := activitypass.New(db)
	activityRecorder.SetSink(func(userID, eventType, sourceID string, at time.Time) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		res, err := passService.RecordEvent(ctx, userID, eventType, sourceID, at)
		if err != nil {
			logsafe.Printf("[pass] record %s for %s failed: %v", eventType, userID, err)
		}
		if wsHub == nil {
			return
		}
		// Daily quests read live from the source tables, so content creation
		// changes them even when the pass award was capped or duplicated.
		dailyRelevant := eventType == string(achievements.EventEntryCreated) ||
			eventType == string(achievements.EventCommentCreated)
		if !res.Applied && !dailyRelevant {
			return
		}
		if err := wsHub.PublishProgressUpdated(userID); err != nil {
			logsafe.Printf("[pass] publish update %s for %s failed: %v", eventType, userID, err)
		}
	})
	achEngine.SetPassSink(func(ctx context.Context, userID, sourceType, sourceID string, points int, at time.Time) error {
		_, err := passService.RecordEventPoints(ctx, userID, sourceType, sourceID, points, at)
		return err
	})
	achEngine.SetProgressNotifier(func(userID string) {
		if wsHub == nil || userID == "" {
			return
		}
		if err := wsHub.PublishProgressUpdated(userID); err != nil {
			logsafe.Printf("[pass] publish daily update for %s failed: %v", userID, err)
		}
		// Daily claims/settles also credit drops; refresh the wallet/profile
		// balance of every open client for this user.
		if err := wsHub.PublishProfileUpdated(userID); err != nil {
			logsafe.Printf("[pass] publish daily profile update for %s failed: %v", userID, err)
		}
	})
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		applied, err := passService.InitialBackfill(ctx, time.Now())
		if err != nil {
			log.Printf("[pass] initial backfill failed: %v", err)
		} else if applied > 0 {
			log.Printf("[pass] initial backfill applied %d awards", applied)
		}
	}()
	if err := activity.MaintainPartitions(context.Background(), db, 6); err != nil {
		log.Printf("[activity] partition maintenance failed: %v", err)
	}
	go func() {
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			if err := activity.MaintainPartitions(context.Background(), db, 6); err != nil {
				log.Printf("[activity] partition maintenance failed: %v", err)
			}
		}
	}()

	profilesHandler := handlers.NewProfilesHandler(db)
	profilesHandler.SetRedis(redis)
	profilesHandler.SetAchievementEngine(achEngine)
	profilesHandler.SetHub(wsHub)
	profilesHandler.SetSearchIndexer(searchIndexer)
	privacySettingsHandler := handlers.NewPrivacySettingsHandler(db)
	privacySettingsHandler.SetRedis(redis)
	privacySettingsHandler.SetHub(wsHub)
	privacySettingsHandler.SetSearchIndexer(searchIndexer)
	likesHandler := handlers.NewLikesHandler(db, redis)
	likesHandler.SetWebSocketHub(wsHub)
	likesHandler.SetAchievementEngine(achEngine)
	notificationsHandler := handlers.NewNotificationsHandler(db)
	notificationsHandler.SetRedis(redis)
	notificationsHandler.SetWebSocketHub(wsHub)

	// Web Push (PWA): VAPID-keyed push sender + subscription/preferences handler.
	// push.New returns nil when VAPID keys are not configured, disabling push
	// cleanly (no-op delivery + ServiceUnavailable on the management endpoints).
	pushService := push.New(db)
	pushHandler := handlers.NewPushHandler(pushService)

	// Notification service: one instance carries the DB, Redis, WebSocket hub
	// and push sender. Injected into every handler and the CRUD engine that
	// emits notifications so delivery, cache invalidation and push share one
	// path instead of a package-level global.
	notifService := notifications.New(db, redis, wsHub, pushService)
	// Milestone unlocks land in the notifications panel (no toast).
	achEngine.Notifier = handlers.NewAchievementNotifier(notifService, db)
	// Automatic award grants notify "@curator вручил награду".
	achEngine.AwardNotifier = handlers.NewAchievementNotifier(notifService, db)
	likesHandler.SetNotifier(notifService)

	rpcHandler := rpc.NewRPCHandler(db)
	rpcHandler.SetRedis(redis)
	rpcHandler.SetWebSocketHub(wsHub)
	rpcHandler.SetAchievementEngine(achEngine)
	rpcHandler.SetNotifier(notifService)
	rpcHandler.SetSearchIndexer(searchIndexer)

	// Profile-wall domain service: owns the wall read queries, write side
	// effects, cache invalidation, achievement events and interaction privacy
	// gate. One instance, injected into the generic CRUD engine so the
	// engine's registry hooks can delegate (crudengine.SetWall).
	wallService := wall.New(db, redis, wsHub, notifService)
	wallService.SetAchievementEngine(achEngine)

	engine := crudengine.New(db, wsHub)
	engine.SetRedis(redis)
	engine.SetAchievementEngine(achEngine)
	engine.SetWall(wallService)
	engine.SetSearchIndexer(searchIndexer)
	searchHandler := handlers.NewSearchHandler(db)
	searchHandler.SetSearchService(searchService)
	feedHandler := handlers.NewFeedHandler(db)
	feedHandler.SetRedis(redis)
	historyHandler := handlers.NewHistoryHandler(db)
	favoritesHandler := handlers.NewFavoritesHandler(db)
	sidebarTabsHandler := handlers.NewSidebarTabsHandler(db)
	userSettingsHandler := handlers.NewUserSettingsHandler(db)
	messengerHandler := messenger.NewMessengerHandler(db, wsHub)
	messengerHandler.SetSystemDB(systemDB)
	messengerHandler.SetRedis(redis)
	botsService := bots.NewService(systemDB, redis)
	botsService.SetHub(wsHub)
	messengerHandler.SetBotUpdates(botsService)
	// Login alerts through the @gomo6 service thread (phase 1 notifications).
	// Wired here because messengerHandler is created at this point.
	// Best-effort: SendServiceNotification logs its own failures, never fatal.
	authHandler.SetServiceNotifier(func(userID, text string) {
		var svcID string
		if err := db.QueryRow(
			`SELECT id FROM users WHERE username = $1 AND COALESCE(is_service, false)`,
			handlers.ServiceAccountName(),
		).Scan(&svcID); err != nil {
			return // not seeded yet — stay silent
		}
		if err := messengerHandler.SendServiceNotification(svcID, userID, text); err != nil {
			logsafe.Printf("[ADMIN-SERVICE] login notify failed for user %s: %v", userID, err)
		}
	})
	messengerHandler.SetPushService(pushService)
	channelChatHandler := gomosubchat.NewHandler(db, wsHub)
	// Content moderation: report filing (any user) + moderator queue/triage.
	moderationHandler := moderation.NewHandler(db, redis, wsHub)
	// Support tickets: user bug reports / contact-the-admin threads.
	ticketsHandler := tickets.NewHandler(db, wsHub)
	// Sanction notifications ("почему меня забанили") go through the shared
	// notification service.
	moderationHandler.SetNotifier(notifService)
	// Moderated username/nickname/avatar edits refresh the search document.
	moderationHandler.SetSearchIndexer(searchIndexer)

	// Auto-signals: a scan of the activity ledger (bursts) and the content tables
	// (duplicates) files system reports for a human to review — it never
	// sanctions anyone. Runs once at startup, then every few minutes.
	go func() {
		ctx := context.Background()
		if n, err := moderationHandler.RunSignalScan(ctx); err != nil {
			log.Printf("[signals] initial scan failed: %v", err)
		} else if n > 0 {
			log.Printf("[signals] initial scan filed %d report(s)", n)
		}
		moderationHandler.StartSignalLoop(ctx)
	}()
	audioHandler := handlers.NewAudioHandler()
	userStatusHandler := handlers.NewUserStatusHandler(db, wsHub)
	actieyeHandler := handlers.NewActiEyeHandler(db)
	gamificationHandler := handlers.NewGamificationHandler()
	giftsHandler := gifts.NewGiftsHandler(db)
	giftsHandler.SetRedis(redis)
	giftsHandler.SetWebSocketHub(wsHub)
	// Gift messages go through the messenger write path (encryption, preview,
	// typed envelope, realtime) instead of a raw INSERT of their own.
	giftsHandler.SetMessenger(messengerHandler)
	giftAdminHandler := gifts.NewGiftAdminHandler(db)
	giftAdminHandler.SetRedis(redis)
	dropsHandler := drops.NewDropsHandler(db)
	dropsHandler.SetAchievementEngine(achEngine)
	balanceNotifier := func(userIDs ...string) {
		if wsHub == nil {
			return
		}
		for _, userID := range userIDs {
			if userID == "" {
				continue
			}
			if err := wsHub.PublishProfileUpdated(userID); err != nil {
				logsafe.Printf("[drops] publish profile_updated for %s failed: %v", userID, err)
			}
		}
	}
	dropsHandler.SetBalanceNotifier(balanceNotifier)
	botDropsService := drops.NewBotDropsService(systemDB)
	botDropsService.SetBalanceNotifier(balanceNotifier)
	botDropsService.SetPaymentNotifier(func(ctx context.Context, botID string, payment drops.BotPayment) {
		if err := botsService.EnqueueUpdate(ctx, botID, "drops_payment", map[string]any{"drops_payment": payment}); err != nil {
			logsafe.Printf("[bot-drops] payment update %s failed for bot %s: %v", payment.ID, botID, err)
		}
	})
	dropsHandler.SetBotDropsService(botDropsService)
	friendsHandler := handlers.NewFriendsHandler(db)
	friendsHandler.SetRedis(redis)
	friendsHandler.SetWebSocketHub(wsHub)
	friendsHandler.SetNotifier(notifService)
	friendsHandler.SetAchievementEngine(achEngine)
	// Quest surface (progress, idempotent claims, chest inventory).
	questsHandler := handlers.NewQuestsHandler(db, achEngine)
	// Activity Pass surface (season, own progress, claims, leaderboard).
	passHandler := handlers.NewPassHandler(db, passService, achEngine)
	passHandler.SetChangeNotifier(func(userID string) {
		if wsHub == nil || userID == "" {
			return
		}
		if err := wsHub.PublishProgressUpdated(userID); err != nil {
			logsafe.Printf("[pass] publish claim/chest update for %s failed: %v", userID, err)
		}
		if err := wsHub.PublishProfileUpdated(userID); err != nil {
			logsafe.Printf("[pass] publish claim/chest profile update for %s failed: %v", userID, err)
		}
	})
	emojiPacksHandler := handlers.NewEmojiPacksHandler(db)
	stickerPacksHandler := handlers.NewStickerPacksHandler(db)
	var storageHandler *storageHandlers.StorageHandler
	storageClient, err := stor.NewStorageClient()
	if err != nil {
		log.Printf("Warning: failed to initialize storage client: %v", err)
		storageHandler = nil
	} else {
		storageHandler = storageHandlers.NewStorageHandler(storageClient, systemDB)
		storageHandler.StartOrphanCleanup()
	}
	messengerHandler.SetStorage(storageClient)
	botsService.SetStorage(storageClient)
	// Stories: 24h photo/video/text stories for users and GomoSubs.
	storiesHandler := stories.NewHandler(db, wsHub)
	if storageClient != nil {
		storiesHandler.SetMediaDeleter(storageClient)
	}
	storiesHandler.StartMaintenance(context.Background(), 30*time.Minute)

	awardsAdminHandler := handlers.NewAwardsAdminHandler(db, storageClient, notifService)
	awardsAdminHandler.SetEngine(achEngine)

	// Client-side error reporting handler
	clientErrorsHandler := handlers.NewClientErrorsHandler(db)
	clientErrorsHandler.StartClientErrorRetention()
	translationsHandler := translations.New(db)

	// Admin-only request metrics (per-route counts, latency, 4xx/5xx/429).
	// Zero-dependency in-memory counters from MetricsMiddleware. Use this to spot
	// N+1 request storms, chatty endpoints and rate-limit floods without log
	// spelunking: sorted by request volume, error rates included.
	router.GET("/api/v1/metrics",
		middleware.AuthMiddleware(authService),
		adminOnlyMiddleware(db),
		func(c *gin.Context) {
			c.JSON(200, middleware.MetricsSnapshot())
		})

	// WebSocket handler disabled for now
	// wsHandler := handlers.NewWebSocketHandler(wsHub)

	// API routes
	api := router.Group("/api/v1")
	{
		// Audio metadata endpoint. Authenticated + per-user rate limited: guests
		// have no reason to parse server-side metadata, and the multipart parse
		// touches disk, so anonymous unlimited access was a disk-exhaustion DoS
		// (the endpoint used to write any-size uploads to /tmp).
		api.POST("/audio/metadata",
			middleware.AuthMiddleware(authService),
			middleware.AuthRateLimitMiddleware(audioRateLimiter),
			audioHandler.ExtractAudioMetadata)

		// Gamification playground (dev-dashboard): stateless chest sessions, so
		// the surface is open — the state round-trips with the client and no
		// reward/currency is granted yet. Gated + authed when the feature ships.
		api.GET("/gamification/catalog", gamificationHandler.GetCatalog)
		api.POST("/gamification/chests/start", gamificationHandler.StartChest)
		api.POST("/gamification/chests/tap", gamificationHandler.TapChest)

		// Test endpoint to verify AuthMiddleware works
		api.GET("/test-auth", middleware.AuthMiddleware(authService), func(c *gin.Context) {
			claimsInterface, _ := c.Get("claims")
			claims := claimsInterface.(*auth.Claims)
			c.JSON(200, gin.H{"user_id": claims.UserID, "message": "Auth works!"})
		})

		// Auth routes
		authGroup := api.Group("/auth")
		{
			authGroup.POST("/register", middleware.AuthRateLimitMiddleware(registerRateLimiter), authHandler.Register)
			authGroup.POST("/login", middleware.AuthRateLimitMiddleware(loginRateLimiter), authHandler.Login)
			// Refresh authenticates using the HttpOnly refresh cookie (or the
			// legacy bearer+JSON contract for API clients). Access may already be expired.
			authGroup.POST("/refresh", authHandler.Refresh)
			// Logout is CSRF-protected and can revoke a browser session using its
			// HttpOnly refresh cookie even after the access cookie has expired.
			authGroup.POST("/logout", authHandler.Logout)
			// Apply both caching and rate limiting to /me endpoint
			authGroup.GET("/me",
				middleware.AuthCacheMiddleware(authService, redis),
				middleware.AuthRateLimitMiddleware(authRateLimiter),
				authHandler.GetMe)
			authGroup.POST("/password", middleware.AuthMiddleware(authService), authHandler.UpdatePassword)

			// 2FA endpoints
			auth2fa := authGroup.Group("/2fa")
			auth2fa.Use(middleware.AuthMiddleware(authService))
			{
				auth2fa.POST("/setup", authHandler.SetupTOTP)
				auth2fa.POST("/verify-and-enable", authHandler.VerifyAndEnableTOTP)
				auth2fa.POST("/disable", authHandler.DisableTOTP)
				auth2fa.GET("/status", authHandler.Get2FAStatus)
			}
			// Verify 2FA during login (uses partial token, no full auth middleware)
			authGroup.POST("/verify-2fa", middleware.AuthRateLimitMiddleware(verify2FARateLimiter), authHandler.Verify2FA)

			// WebAuthn/Passkeys endpoints
			if webauthnHandler != nil {
				webauthnGroup := authGroup.Group("/webauthn")
				{
					// Login with passkey (no auth required upfront). Pre-auth IP
					// rate limiting: without it the 5-minute session window allows
					// unbounded assertion attempts.
					webauthnGroup.GET("/login/begin", middleware.AuthRateLimitMiddleware(webauthnLoginLimiter), webauthnHandler.BeginLogin)
					webauthnGroup.POST("/login/finish", middleware.AuthRateLimitMiddleware(webauthnLoginLimiter), webauthnHandler.FinishLogin)

					// Manage passkeys (requires auth)
					webauthnProtected := webauthnGroup.Group("")
					webauthnProtected.Use(middleware.AuthMiddleware(authService))
					{
						webauthnProtected.POST("/register/begin", webauthnHandler.BeginRegistration)
						webauthnProtected.POST("/register/finish", webauthnHandler.FinishRegistration)
						webauthnProtected.GET("/credentials", webauthnHandler.ListCredentials)
						webauthnProtected.DELETE("/credentials/:credentialId", webauthnHandler.DeleteCredential)
						// Fresh passkey ceremony ("use passkey instead of password")
						// for sensitive account actions. Per-user limited like /me.
						webauthnProtected.POST("/reauth/begin", middleware.AuthRateLimitMiddleware(authRateLimiter), webauthnHandler.BeginReauth)
						webauthnProtected.POST("/reauth/finish", middleware.AuthRateLimitMiddleware(authRateLimiter), webauthnHandler.FinishReauth)
					}
				}
			}

			// Session management endpoints
			authGroup.GET("/sessions", middleware.AuthMiddleware(authService), authHandler.ListSessions)
			authGroup.DELETE("/sessions", middleware.AuthMiddleware(authService), authHandler.DeleteAllOtherSessions)
			authGroup.DELETE("/sessions/:id", middleware.AuthMiddleware(authService), authHandler.DeleteSession)
		}
	}

	// REST compatibility routes
	rest := router.Group("/api/v1")
	{
		// Populate claims if auth token is present (does not block anonymous requests).
		// MUST run BEFORE DataCacheMiddleware: the cache key is bound to the viewer
		// identity (see data_cache.go), otherwise per-user responses (profile walls,
		// friends, privacy settings, likes) would be cached across users and even
		// served to anonymous visitors on cache hits. It also runs BEFORE the rate
		// limiter so authenticated requests are keyed by user ID, not IP.
		rest.Use(middleware.OptionalAuthMiddlewareWithDB(authService, db))
		// Authenticated activity refreshes the user's presence marker so
		// last_seen tracks real usage, not just the WebSocket connection
		// (throttled to one touch per 5 minutes per user). Runs BEFORE the data
		// cache so cache hits still count as activity.
		if wsHub != nil {
			rest.Use(middleware.PresenceActivity(wsHub.TouchPresence, websocket.PresenceTouchEvery))
		}
		// Apply data caching middleware for GET requests (2 minute TTL). Cache hits
		// abort before the rate limiter below, so repeated reads within the TTL are
		// free: no rate-limit budget burned and no DB hit. Only cache misses and
		// write requests consume the rate-limit budget.
		rest.Use(middleware.DataCacheMiddleware(redis, middleware.DefaultDataCacheTTL))
		// Global rate limiting: per-user budget for authenticated requests, per-IP
		// for anonymous (env-tunable). See global_rate_limit.go.
		rest.Use(middleware.GlobalRateLimitMiddleware(globalRateLimiter))

		// Search endpoint (full-text, public). A stricter IP-keyed limiter sits
		// on top of the global per-IP budget because anonymous search is a
		// username enumeration surface (L1). Authenticated callers are keyed by
		// user ID instead. The "search" Redis prefix keeps this budget separate
		// from the auth limiters' (login/register/auth-me), so searching can
		// never deplete a user's login budget or vice versa. Repeated identical
		// queries are served from the data cache (applied above), so this
		// budget only burns on distinct searches.
		searchRateLimiter := middleware.NewAuthRateLimiterWithPrefix("search", redis, 120, time.Minute)
		rest.GET("/search", middleware.IPRateLimitMiddleware(searchRateLimiter), searchHandler.Search)

		// Link preview (OpenGraph) for link cards. Authenticated + CSRF + its own
		// IP budget: fetching arbitrary URLs is an SSRF surface, so it is never
		// anonymous and stays tightly rate-limited. The fetcher blocks private
		// addresses at dial time.
		previewFetcher := linkpreview.New(redis)
		linkPreviewHandler := handlers.NewLinkPreviewHandler(previewFetcher)
		linkPreviewLimiter := middleware.NewAuthRateLimiterWithPrefix("linkpreview", redis, ogEnvLimit("LINK_PREVIEW_RATE_LIMIT_PER_MIN", 30), time.Minute)
		rest.POST("/link-preview",
			middleware.AuthCacheMiddleware(authService, redis),
			middleware.ValidateCSRFMiddleware(),
			middleware.IPRateLimitMiddleware(linkPreviewLimiter),
			linkPreviewHandler.Get,
		)

		// Third-party image proxy: user content (avatars, post attachments,
		// link-card covers) may point outside our storage. Loading those URLs
		// directly in the browser leaks every viewer's IP/UA to the author's
		// server. The proxy fetches the bytes with the same SSRF-hardened dialer
		// as link previews and serves them same-origin. Registered outside the
		// `rest` group so the JSON data cache never stores binary bodies.
		mediaProxyLimiter := middleware.NewAuthRateLimiterWithPrefix("mediaproxy", redis, 120, time.Minute)
		router.GET("/api/v1/media/proxy",
			middleware.IPRateLimitMiddleware(mediaProxyLimiter),
			handlers.NewMediaProxyHandler(previewFetcher).Proxy,
		)

		// Unified personalized feed (threads + wall posts, scored per viewer).
		// Rides the optional-auth + data-cache middleware above, so personalized
		// responses are cached per viewer identity (see data_cache.go).
		rest.GET("/feed", feedHandler.GetUserFeed)

		// Public endpoints (no auth required)
		rest.GET("/profiles", profilesHandler.GetProfiles)
		// Batch display data for every author on a page: replaces the per-user
		// profiles + user_roles + customization triple (the frontend N+1).
		rest.GET("/profiles/summary", profilesHandler.GetProfileSummaries)
		// @-mention autocomplete + batched mention-chip resolution (privacy-applied
		// avatar/profile projection; registered before the /profiles/:id param route).
		rest.GET("/profiles/search", profilesHandler.SearchMentionUsers)
		rest.GET("/profiles/mentions", profilesHandler.GetMentionProfiles)
		rest.GET("/profiles/:id", profilesHandler.GetProfile)
		rest.GET("/boards", boardsHandler.GetBoards)
		rest.GET("/boards/:id", boardsHandler.GetBoard)
		rest.GET("/tags", tagsHandler.ListTags)
		rest.GET("/threads", threadsHandler.GetThreads)
		rest.GET("/threads/:id", threadsHandler.GetThread)
		rest.GET("/threads/:id/reactions", rpcHandler.GetThreadReactionDetails)
		rest.GET("/threads/:id/votes", rpcHandler.GetThreadVoteDetails)
		rest.GET("/posts", postsHandler.GetPosts)
		rest.GET("/posts/:id", postsHandler.GetPost)
		rest.GET("/posts/:id/reactions", rpcHandler.GetPostReactionDetails)
		rest.GET("/posts/:id/votes", rpcHandler.GetPostVoteDetails)
		rest.GET("/wall-posts/:id/reactions", rpcHandler.GetWallPostReactionDetails)
		rest.GET("/wall-posts/:id/votes", rpcHandler.GetWallPostVoteDetails)
		rest.GET("/wall-comments/:id/votes", rpcHandler.GetWallCommentVoteDetails)

		// Invite info (public — shows board name + status before joining)
		rest.GET("/invites/:code", boardsHandler.GetInviteInfo)

		// User status endpoints
		rest.GET("/users/online", userStatusHandler.GetOnlineUsers)
		rest.GET("/users/:id/status", userStatusHandler.GetUserStatus)
		rest.POST("/users/status/bulk", userStatusHandler.GetBulkUserStatus)

		// ActiEye — personal activity summary (gradient counters + visit streak).
		rest.GET("/actieye", actieyeHandler.GetSummary)

		// Profile visibility flags (public — the profile page needs to know whether
		// a foreign profile is private and which sections are hidden to render the
		// right tabs and the "private profile" wall notice). The generic
		// privacy_settings CRUD surface is viewer-scoped, so it cannot serve this.
		// The flags are the same rules the server enforces on content, so exposing
		// them leaks nothing that was hidden.
		privacyHandler := handlers.NewPrivacyHandler(db)
		rest.GET("/users/:id/privacy", privacyHandler.GetUserPrivacy)

		// Profile appearance (public) — nickname CSS, badge and background of a
		// user, needed to render someone else's nickname styling. The generic
		// /profile_customization surface is scoped to the caller's own user_id
		// (TableMeta.UserScopedRead), so it can only ever return the caller's own
		// row; without this route a viewer never saw any nickname colour but
		// their own.
		rest.GET("/users/:id/customization", profilesHandler.GetUserCustomization)

		// Profile statistics (public): maintained totals, the aura breakdown and
		// the daily activity series from the append-only ledger. One request
		// replaces the ~10 the stats page used to make. Visibility follows the
		// profile rules (private profile / private_hide_stats) and the detailed
		// part needs show_detailed_stats for non-owners.
		rest.GET("/users/:id/stats", profilesHandler.GetUserStats)

		// Push VAPID public key (public) — needed by the frontend before it can
		// call PushManager.subscribe / show the permission prompt.
		rest.GET("/push/vapid-public-key", pushHandler.GetVAPIDPublicKey)

		// Gift catalog (public)
		rest.GET("/gift_catalog", giftsHandler.GetGiftCatalog)
		rest.GET("/gifts/:giftCatalogID/upgrade-options", giftsHandler.GetUpgradeOptions)
		// User gifts (public)
		rest.GET("/user_gifts", giftsHandler.GetUserGifts)
		// Single gift record (public). Static segment is unambiguous with the
		// list route above; messenger gift cards read it by record id.
		rest.GET("/user_gifts/:id", giftsHandler.GetUserGift)
		// Follower / following / friends lists and social counters of a public
		// profile. Optional auth: a guest sees them when the owner's privacy
		// allows everyone — the handler applies the same per-list audience and
		// block gates as the profile page.
		rest.GET("/follows/followers", friendsHandler.GetFollowers)
		rest.GET("/follows/following", friendsHandler.GetFollowing)
		rest.GET("/friends", friendsHandler.GetFriends)
		rest.GET("/friends/counts", friendsHandler.GetSocialCounts)
		// Deprecated aliases (kept for older cached web clients).
		rest.GET("/friends/subscribers", friendsHandler.GetFollowers)
		rest.GET("/friends/subscriptions", friendsHandler.GetFollowing)
		// Client-side JavaScript error reporting (public, rate-limited)
		rest.POST("/client-errors", clientErrorsHandler.ReportClientError)

		// Community translations — public read (serves the effective overlay),
		// ranked by net votes with the caller's own vote when authenticated.
		rest.GET("/translations", translationsHandler.ListTranslations)

		// Quest progress (public read with optional auth; the handler applies
		// the achievements privacy rule for other users' pages).
		rest.GET("/quests/progress", questsHandler.GetProgress)

		// Additional tables (frontend compatibility)
		//
		// Universal CRUD routes are generated from the declarative table
		// registry (crudengine.GenericTables) by registerGenericTableRoutes
		// below — each table declares its read group (guest/authenticated),
		// write methods and middleware group in ONE place. Previously every
		// table needed ~8 manual registrations across three groups and a
		// missing one silently 404'd the endpoint (the recurring "GET-only
		// routes made Gin return 404" bug).
		//
		// Security notes:
		//  - Personal tables are viewer-scoped by genericReadScopeUser, so
		//    anonymous callers receive an empty result set — never another
		//    user's rows.
		//  - The gomosub structure tables carry an extra board-visibility
		//    predicate (genericGomosubVisibility): rows of PRIVATE gomosubs
		//    are invisible to guests and non-members.
		//  - Profile walls apply the same per-wall privacy predicate as the
		//    authenticated path (private walls stay hidden).
		genericRead := rest.Group("")
		{
			// Emoji routes that are NOT part of the generic CRUD surface: the
			// public catalog, the by-slug public gate and the guest emoji resolver.
			genericRead.GET("/emoji_packs/catalog", emojiPacksHandler.GetCatalog)
			genericRead.GET("/emoji_packs/by-slug/:slug", emojiPacksHandler.GetPackBySlug)
			genericRead.GET("/emoji_packs/by-id/:id", emojiPacksHandler.GetPackByID)
			genericRead.POST("/custom_emojis/resolve", emojiPacksHandler.ResolveEmojis)
			genericRead.GET("/sticker_packs/catalog", stickerPacksHandler.GetCatalog)
			genericRead.GET("/sticker_packs/by-slug/:slug", stickerPacksHandler.GetPackBySlug)
			genericRead.GET("/sticker_packs/by-id/:id", stickerPacksHandler.GetPackByID)
		}

		genericProtected := rest.Group("")
		genericProtected.Use(middleware.AuthCacheMiddleware(authService, redis))
		genericProtected.Use(middleware.ValidateCSRFMiddleware())
		// Mutating requests from a muted/banned user are rejected here.
		genericProtected.Use(middleware.SanctionGateMiddleware(db, redis))

		// The authenticated group for tables whose writes must run through the
		// RLS middleware chain (emoji tables). Declared here so the generic
		// route loop can target it; the rest of the protected endpoints below
		// reuse this same group.
		protected := rest.Group("")
		protected.Use(middleware.AuthCacheMiddleware(authService, redis))
		protected.Use(middleware.RLSSetConfigMiddleware(db))
		// Mutating requests from a muted/banned user are rejected here (staff
		// bypass inside the middleware).
		protected.Use(middleware.SanctionGateMiddleware(db, redis))

		// Generate every generic CRUD route from the registry: guest GETs on
		// genericRead, authenticated GETs and writes on genericProtected, and
		// emoji writes on protected.
		registerGenericTableRoutes(genericRead, genericProtected, protected, engine.HandleTableRequest)

		// Protected endpoints (the `protected` group itself is declared above,
		// next to the generic CRUD routes — see registerGenericTableRoutes).
		{

			protected.POST("/profiles", func(c *gin.Context) {
				c.JSON(501, gin.H{"error": "Profile creation not implemented"})
			})
			protected.PUT("/profiles/:id", profilesHandler.UpdateProfile)
			// Standalone privacy page: presets + granular v2 config. The
			// handler syncs the legacy columns and invalidates the read caches.
			protected.GET("/privacy/settings", privacySettingsHandler.Get)
			protected.PUT("/privacy/settings", middleware.ValidateCSRFMiddleware(), privacySettingsHandler.Put)
			protected.POST("/boards", boardsHandler.CreateBoard)
			protected.PUT("/boards/:id", boardsHandler.UpdateBoard)
			protected.POST("/boards/:id/invites", boardsHandler.CreateInvite)
			protected.GET("/boards/:id/invites", boardsHandler.GetInvites)
			protected.DELETE("/boards/:id/invites/:inviteId", boardsHandler.DeleteInvite)
			protected.POST("/invites/:code/accept", boardsHandler.AcceptInvite)
			protected.PUT("/threads/:id", threadsHandler.UpdateThread)
			protected.PUT("/threads", threadsHandler.UpdateThread)
			protected.PUT("/posts/:id", postsHandler.UpdatePost)
			protected.PUT("/posts", postsHandler.UpdatePost)
			protected.DELETE("/threads", threadsHandler.DeleteThread)
			protected.DELETE("/posts", postsHandler.DeletePost)

			// Board backup/import was removed as a feature: it exported every
			// member's email to the board owner. There is no replacement.

			// Likes (thread replies only — threads and wall posts use votes below)
			protected.POST("/posts/:id/like", likesHandler.LikePost)
			protected.DELETE("/posts/:id/like", likesHandler.UnlikePost)
			protected.DELETE("/posts/:id", postsHandler.DeletePost)
			// Votes (up/down, Reddit-style) for threads, wall posts and comments
			protected.PUT("/threads/:id/vote", rpcHandler.SetThreadVote)
			protected.PUT("/wall-posts/:id/vote", rpcHandler.SetWallPostVote)
			protected.PUT("/posts/:id/vote", rpcHandler.SetPostVote)
			protected.PUT("/wall-comments/:id/vote", rpcHandler.SetWallCommentVote)
			// Reactions (detail pages)
			protected.PUT("/threads/:id/reaction", rpcHandler.SetThreadReaction)
			protected.DELETE("/threads/:id/reaction", rpcHandler.DeleteThreadReaction)
			protected.PUT("/posts/:id/reaction", rpcHandler.SetPostReaction)
			protected.DELETE("/posts/:id/reaction", rpcHandler.DeletePostReaction)
			protected.PUT("/wall-posts/:id/reaction", rpcHandler.SetWallPostReaction)
			protected.DELETE("/wall-posts/:id/reaction", rpcHandler.DeleteWallPostReaction)
			protected.GET("/user/reaction-settings", rpcHandler.GetReactionSettings)
			protected.PUT("/user/reaction-settings", rpcHandler.UpdateReactionSettings)

			// Viewing history («История») — record an opened item, list it,
			// or clear the whole history.
			protected.POST("/history", historyHandler.RecordView)
			protected.GET("/history", historyHandler.GetHistory)
			protected.DELETE("/history", historyHandler.ClearHistory)

			// Favorites («Избранное») — bookmark threads and wall posts.
			protected.POST("/favorites", favoritesHandler.AddFavorite)
			protected.GET("/favorites", favoritesHandler.GetFavorites)
			protected.GET("/favorites/ids", favoritesHandler.GetFavoriteIds)
			protected.DELETE("/favorites/:itemType/:itemId", favoritesHandler.RemoveFavorite)

			// Feed feedback («не интересно») + profile visits (ranking signals).
			protected.POST("/feed/feedback", feedHandler.SubmitFeedback)
			protected.POST("/profiles/:id/view", feedHandler.RecordProfileView)

			// Gomo Wrapped: owner-only annual summary for the interactive
			// slides + optional story publication. No target id is accepted —
			// the handler always aggregates the authenticated caller's own
			// content, so private profiles/hidden data can never leak.
			protected.GET("/wrapped", profilesHandler.GetMyWrapped)

			// Quests: full-session opens (credited at once) + idempotent claims, self only.
			protected.POST("/quests/claim", questsHandler.Claim)
			protected.POST("/quests/reconcile", questsHandler.Reconcile)
			protected.POST("/quests/chests/:id/open", questsHandler.OpenChest)

			// Daily quests: rotating server-day set, self only (every read
			// settles yesterday, so reads write).
			protected.GET("/quests/daily", questsHandler.GetDaily)
			protected.POST("/quests/daily/claim", questsHandler.ClaimDaily)

			// Activity Pass: free seasonal progression fed by the activity
			// ledger and daily quests; drops + chests rewards.
			protected.GET("/pass/season", passHandler.GetSeason)
			protected.GET("/pass/me", passHandler.GetMe)
			protected.POST("/pass/claim", passHandler.Claim)
			protected.GET("/pass/leaderboard", passHandler.GetLeaderboard)
			protected.GET("/pass/attention", passHandler.GetAttention)
			protected.POST("/pass/chests/:id/open", passHandler.OpenChest)

			// Custom sidebar tabs (synced across devices).
			protected.GET("/sidebar_tabs", sidebarTabsHandler.GetTabs)
			protected.POST("/sidebar_tabs", sidebarTabsHandler.CreateTab)
			protected.PUT("/sidebar_tabs/:id", sidebarTabsHandler.UpdateTab)
			protected.DELETE("/sidebar_tabs/:id", sidebarTabsHandler.DeleteTab)

			// Appearance settings (theme/mode), synced across devices.
			protected.GET("/user/settings", userSettingsHandler.Get)
			protected.PUT("/user/settings", userSettingsHandler.Update)

			// Notifications
			protected.GET("/notifications", notificationsHandler.GetNotifications)
			protected.GET("/notifications/:id", notificationsHandler.GetNotification)
			protected.PUT("/notifications/:id/read", notificationsHandler.MarkAsRead)
			protected.PUT("/notifications/read-all", notificationsHandler.MarkAllAsRead)
			protected.GET("/notifications/unread-count", notificationsHandler.GetUnreadCount)

			// Push (PWA) — subscription management + per-type preferences. The
			// VAPID public key endpoint is registered separately on the public
			// rest group (GetVAPIDPublicKey), since the frontend needs it before
			// the browser will show the permission prompt.
			protected.POST("/push/subscribe", pushHandler.Subscribe)
			protected.DELETE("/push/subscribe", pushHandler.Unsubscribe)
			protected.GET("/push/preferences", pushHandler.GetPreferences)
			protected.PUT("/push/preferences", pushHandler.UpdatePreferences)

			// Gifts
			protected.POST("/gifts/send", giftsHandler.SendGift)

			// Content moderation
			// Report filing is open to any authenticated user (own rate-limit
			// budget); the queue and triage endpoints require the moderator or
			// admin role (checked by middleware + handler).
			protected.POST("/moderation/reports",
				middleware.AuthRateLimitMiddleware(moderationReportLimiter),
				moderationHandler.CreateReport)
			protected.GET("/moderation/reports", moderationReadMiddleware(db), moderationHandler.ListReports)
			// One report in full: the report, its target, the action trail and the
			// author's sanction/appeal chain.
			protected.GET("/moderation/reports/:id", moderationReadMiddleware(db), moderationHandler.GetReport)
			// Triage: close ONE report (resolve/reject) or every open report of a
			// target. Every action is written to the append-only
			// moderation_actions audit log.
			protected.POST("/moderation/reports/:id/resolve", moderatorOrAdminMiddleware(db), moderationHandler.ResolveReport)
			protected.POST("/moderation/reports/:id/reject", moderatorOrAdminMiddleware(db), moderationHandler.RejectReport)
			protected.POST("/moderation/targets/:targetType/:targetId/resolve", moderatorOrAdminMiddleware(db), moderationHandler.ResolveTargetReports)
			protected.DELETE("/moderation/posts/:postId", moderatorOrAdminMiddleware(db), moderationHandler.DeletePost)

			// Dashboard + audit log (helper-readable).
			// Tag review: admin feed of posts with grey (pending) tags and the
			// approve / reject / merge actions.
			protected.GET("/moderation/feed-stats", moderationReadMiddleware(db), feedHandler.GetFeedStats)
			protected.GET("/moderation/tags/pending", adminOnlyMiddleware(db), tagsHandler.ListPendingTagThreads)
			protected.POST("/moderation/tags/:id/approve", adminOnlyMiddleware(db), tagsHandler.ApproveTag)
			protected.POST("/moderation/tags/:id/reject", adminOnlyMiddleware(db), tagsHandler.RejectTag)
			protected.POST("/moderation/tags/:id/merge", adminOnlyMiddleware(db), tagsHandler.MergeTag)

			// Admin tag dictionary editor (dev-dashboard «Теги»): full list,
			// arbitrary alias / primary swap, unlink, rename and block/unblock.
			// Every mutation is transactional, audited and refreshes caches,
			// thread tag snapshots and the Meilisearch thread documents.
			adminTags := protected.Group("/admin/tags")
			adminTags.Use(adminOnlyMiddleware(db))
			{
				adminTags.GET("", tagsHandler.AdminListTags)
				adminTags.PATCH("/:id", tagsHandler.UpdateTag)
				adminTags.POST("/:id/alias", tagsHandler.AliasTag)
				adminTags.POST("/:id/unlink", tagsHandler.UnlinkTag)
				adminTags.POST("/:id/block", tagsHandler.BlockTag)
				adminTags.POST("/:id/unblock", tagsHandler.UnblockTag)
			}

			protected.GET("/moderation/stats", moderationReadMiddleware(db), moderationHandler.GetStats)
			protected.GET("/moderation/actions", moderationReadMiddleware(db), moderationHandler.ListActions)
			// One audit entry in full.
			protected.GET("/moderation/actions/:id", moderationReadMiddleware(db), moderationHandler.GetAction)

			// Staff roles: helper/moderator/admin. Read by the moderation
			// surface, granted and revoked by admins only.
			protected.GET("/moderation/staff", moderationReadMiddleware(db), moderationHandler.ListStaff)
			protected.POST("/moderation/staff", adminOnlyMiddleware(db), moderationHandler.GrantRole)
			protected.DELETE("/moderation/staff/:userId/:role", adminOnlyMiddleware(db), moderationHandler.RevokeRole)

			// ── Official service account (@gomo6), admin-operated ─────────
			// The account itself can never log in and its messenger is cut
			// off; everything published in its name goes through here with a
			// fresh passkey re-auth per action (X-Reauth-Token) + audit log.
			adminServiceHandler := handlers.NewAdminServiceHandler(db, engine, storiesHandler, storageHandler, profilesHandler)
			adminSvcRead := protected.Group("/admin/service")
			adminSvcRead.Use(adminOnlyMiddleware(db))
			{
				adminSvcRead.GET("/account", adminServiceHandler.ServiceAccountInfo)
			}
			adminSvcWrite := protected.Group("/admin/service")
			adminSvcWrite.Use(
				adminOnlyMiddleware(db),
				handlers.RequireFreshReauth(authService),
				adminServiceHandler.ServiceSudoMiddleware(),
			)
			{
				adminSvcWrite.POST("/wall", adminServiceHandler.ServiceWall)
				adminSvcWrite.PUT("/wall", adminServiceHandler.ServiceWall)
				adminSvcWrite.DELETE("/wall", adminServiceHandler.ServiceWall)
				adminSvcWrite.POST("/customization", adminServiceHandler.ServiceCustomization)
				adminSvcWrite.PUT("/customization", adminServiceHandler.ServiceCustomization)
				adminSvcWrite.POST("/stories", adminServiceHandler.ServiceStory)
				adminSvcWrite.POST("/upload", adminServiceHandler.ServiceUpload)
				adminSvcWrite.PUT("/profile", adminServiceHandler.ServiceProfile)
			}

			// Support tickets: any authenticated user opens/reads their own
			// threads; staff access is role-gated per kind in the handler.
			protected.POST("/tickets",
				middleware.AuthRateLimitMiddleware(supportTicketLimiter),
				ticketsHandler.CreateTicket)
			protected.GET("/tickets", ticketsHandler.ListMine)
			protected.GET("/tickets/:id", ticketsHandler.GetTicket)
			protected.POST("/tickets/:id/messages",
				middleware.AuthRateLimitMiddleware(supportTicketLimiter),
				ticketsHandler.AddMessage)
			protected.POST("/tickets/:id/close", ticketsHandler.CloseTicket)
			protected.POST("/tickets/:id/reopen", ticketsHandler.ReopenTicket)
			protected.GET("/moderation/counters", moderationHandler.GetCounters)
			protected.GET("/moderation/tickets", ticketsHandler.ListStaff)

			// Sanction appeals: any user appeals their own sanction; the queue is
			// moderator-readable and decisions are moderator-only.
			protected.POST("/moderation/appeals", moderationHandler.SubmitAppeal)
			protected.GET("/moderation/appeals/mine", moderationHandler.ListMyAppeals)
			protected.GET("/moderation/sanctions/mine", moderationHandler.ListMySanctions)
			protected.GET("/moderation/appeals", moderationReadMiddleware(db), moderationHandler.ListAppeals)
			protected.POST("/moderation/appeals/:id/accept", moderatorOrAdminMiddleware(db), moderationHandler.DecideAppeal)
			protected.POST("/moderation/appeals/:id/reject", moderatorOrAdminMiddleware(db), moderationHandler.RejectAppeal)

			// User card: sanctions, notes, reports for/against and the activity
			// ledger. Reads are helper-readable; acting is moderator-only.
			protected.GET("/moderation/users/:id", moderationReadMiddleware(db), moderationHandler.GetUserCard)
			protected.GET("/moderation/users/:id/activity", moderationReadMiddleware(db), moderationHandler.GetUserActivity)
			protected.POST("/moderation/users/:id/notes", moderatorOrAdminMiddleware(db), moderationHandler.AddUserNote)
			protected.DELETE("/moderation/users/:id/notes/:noteId", moderatorOrAdminMiddleware(db), moderationHandler.DeleteUserNote)
			protected.POST("/moderation/users/:id/sanctions", moderatorOrAdminMiddleware(db), moderationHandler.ApplySanction)
			protected.DELETE("/moderation/users/:id/sanctions/:sanctionId", moderatorOrAdminMiddleware(db), moderationHandler.RevokeSanction)
			protected.PATCH("/moderation/users/:id/profile", moderatorOrAdminMiddleware(db), moderationHandler.UpdateUserProfile)

			// Drops
			protected.GET("/user/drops", dropsHandler.GetDropsBalance)
			protected.GET("/drops/history", dropsHandler.GetDropsHistory)
			protected.GET("/drops/wallet", dropsHandler.GetWalletInfo)
			protected.POST("/drops/transfer", dropsHandler.TransferDrops)
			protected.GET("/drops/users/search", dropsHandler.SearchUsers)
			protected.GET("/drops/bot-payments/:id", dropsHandler.GetBotPayment)
			protected.POST("/drops/bot-payments/:id/confirm", dropsHandler.ConfirmBotPayment)
			protected.POST("/drops/bot-payments/:id/decline", dropsHandler.DeclineBotPayment)

			// Admin gift management
			protected.GET("/admin/gifts", giftAdminHandler.ListGifts)
			protected.POST("/admin/gifts", giftAdminHandler.CreateGift)
			protected.PUT("/admin/gifts/:id", giftAdminHandler.UpdateGift)
			protected.DELETE("/admin/gifts/:id", giftAdminHandler.DeleteGift)
			// Layer management
			protected.GET("/admin/gifts/:id/layers", giftAdminHandler.ListLayers)
			protected.POST("/admin/gifts/:id/layers", giftAdminHandler.CreateLayer)
			protected.PUT("/admin/gifts/:id/layers/:layerId", giftAdminHandler.UpdateLayer)
			protected.PUT("/admin/gifts/:id/layers/:layerId/chance", giftAdminHandler.UpdateLayerChance)
			protected.DELETE("/admin/gifts/:id/layers/:layerId", giftAdminHandler.DeleteLayer)
			// Gift showcase preferences (owner of the received gift): pin above
			// the collection (max 6) or select one gift to show next to the
			// nickname.
			protected.PUT("/gifts/:giftRecordID/pin", giftsHandler.SetGiftPinned)
			protected.PUT("/gifts/:giftRecordID/nickname", giftsHandler.SetGiftNickname)
			// Gift upgrade
			protected.POST("/gifts/:giftRecordID/upgrade", giftsHandler.UpgradeGift)

			// Admin award management (hand-granted honours). Static paths only
			// so gin's router never conflicts a :param with a sibling literal.
			protected.POST("/admin/awards", awardsAdminHandler.CreateAward)
			protected.PATCH("/admin/awards", awardsAdminHandler.UpdateAward)
			protected.DELETE("/admin/awards", awardsAdminHandler.DeleteAward)
			protected.POST("/admin/awards/image", awardsAdminHandler.UploadAwardImage)
			protected.PUT("/admin/awards/rule", awardsAdminHandler.UpsertAwardRule)
			protected.DELETE("/admin/awards/rule", awardsAdminHandler.DeleteAwardRule)
			protected.GET("/admin/awards/rules", awardsAdminHandler.ListAwardRules)
			protected.POST("/admin/awards/evaluate", awardsAdminHandler.EvaluateAwards)
			protected.POST("/admin/awards/grant", awardsAdminHandler.GrantAward)
			protected.POST("/admin/awards/revoke", awardsAdminHandler.RevokeAward)
			protected.GET("/admin/awards/grants", awardsAdminHandler.ListAwardGrants)

			protected.POST("/messenger/inline-query", middleware.ValidateCSRFMiddleware(), messengerHandler.InlineQuery)

			// -- Messenger (clean API) --
			// Read-only endpoints — higher rate limit (300 req/min)
			messengerRead := protected.Group("")
			messengerRead.Use(middleware.DenyServiceAccount(db, redis))
			messengerRead.Use(middleware.MessengerTransactionMiddleware(db))
			messengerRead.Use(middleware.MessengerRateLimitMiddleware(
				middleware.NewMessengerRateLimiter(redis, 300, 1*time.Minute)))
			{
				messengerRead.GET("/messenger/unread-count", messengerHandler.GetUnreadCount)
				messengerRead.GET("/messenger/conversations", messengerHandler.ListConversations)
				messengerRead.GET("/messenger/conversations/:id/messages", messengerHandler.GetMessages)
				messengerRead.GET("/messenger/conversations/:id/messages/search", messengerHandler.SearchMessages)
				messengerRead.GET("/messenger/conversations/:id/pins", messengerHandler.ListPinnedMessages)
				messengerRead.GET("/messenger/conversations/:id/bot", messengerHandler.GetConversationBotInfo)
				messengerRead.GET("/messenger/conversations/:id/receipts", messengerHandler.GetReceipts)
				messengerRead.GET("/messenger/conversations/:id/attachments", messengerHandler.ListSharedAttachments)
				messengerRead.GET("/messenger/blocks", messengerHandler.ListBlockedUsers)
				messengerRead.GET("/messenger/keys", messengerHandler.ListMyKeys)
				messengerRead.GET("/messenger/users/:userId/keys", messengerHandler.GetUserKeys)
				messengerRead.GET("/messenger/notes-key", messengerHandler.GetNotesKey)
			}

			// Write endpoints — lower rate limit (60 req/min for sends/edits/deletes)
			messengerWrite := protected.Group("")
			messengerWrite.Use(middleware.DenyServiceAccount(db, redis))
			messengerWrite.Use(middleware.MessengerTransactionMiddleware(db))
			messengerWrite.Use(middleware.MessengerRateLimitMiddleware(
				middleware.NewMessengerRateLimiter(redis, 120, 1*time.Minute)))
			{
				messengerWrite.POST("/messenger/blocks/:userId", messengerHandler.BlockUser)
				messengerWrite.DELETE("/messenger/blocks/:userId", messengerHandler.UnblockUser)
				messengerWrite.POST("/messenger/conversations", messengerHandler.GetOrCreateConversation)
				messengerWrite.POST("/messenger/notes", messengerHandler.GetOrCreateNotesConversation)
				messengerWrite.POST("/messenger/conversations/:id/messages", messengerHandler.SendMessage)
				messengerWrite.POST("/messenger/conversations/:id/messages/forward", messengerHandler.ForwardMessages)
				messengerWrite.PUT("/messenger/conversations/:id/messages/:msgId", messengerHandler.EditMessage)
				messengerWrite.PUT("/messenger/conversations/:id/messages/:msgId/notes-meta", messengerHandler.UpdateNotesMeta)
				messengerWrite.DELETE("/messenger/conversations/:id/messages/:msgId", messengerHandler.DeleteMessage)
				messengerWrite.POST("/messenger/conversations/:id/messages/:msgId/reactions", messengerHandler.ToggleReaction)
				messengerWrite.POST("/messenger/conversations/:id/messages/:msgId/voice-listened", messengerHandler.MarkVoiceListened)
				messengerWrite.POST("/messenger/conversations/:id/read", messengerHandler.MarkRead)
				messengerWrite.POST("/messenger/conversations/:id/delivered", messengerHandler.MarkDelivered)
				messengerWrite.POST("/messenger/conversations/:id/pin", messengerHandler.TogglePin)
				messengerWrite.POST("/messenger/conversations/:id/bot-callback", messengerHandler.SendBotCallback)
				messengerWrite.POST("/messenger/conversations/:id/bot-draft/stop", messengerHandler.StopBotDraft)
				messengerWrite.POST("/messenger/conversations/:id/inline-result", messengerHandler.SendInlineResult)
				messengerWrite.POST("/messenger/conversations/:id/webapp/launch", messengerHandler.LaunchBotWebApp)
				messengerWrite.POST("/messenger/conversations/:id/webapp/refresh", messengerHandler.RefreshBotWebApp)
				messengerWrite.POST("/messenger/conversations/:id/webapp/data", messengerHandler.SendBotWebAppData)
				messengerWrite.POST("/messenger/conversations/:id/webapp/storage", messengerHandler.WebAppStorage)
				messengerWrite.PUT("/messenger/conversations/:id/mute", messengerHandler.SetMuted)
				messengerWrite.PUT("/messenger/conversations/:id/pin-chat", messengerHandler.SetChatPinned)
				messengerWrite.DELETE("/messenger/conversations/:id", messengerHandler.DeleteConversation)
				messengerWrite.DELETE("/messenger/conversations/:id/messages", messengerHandler.ClearHistory)
				messengerWrite.DELETE("/messenger/conversations/:id/leave", messengerHandler.LeaveConversation)
				messengerWrite.POST("/messenger/conversations/:id/encryption", messengerHandler.UpdateEncryptionMode)
				messengerWrite.PUT("/messenger/keys", messengerHandler.PutDeviceKey)
				messengerWrite.DELETE("/messenger/keys/:deviceId", messengerHandler.DeleteDeviceKey)
				messengerWrite.PUT("/messenger/notes-key", messengerHandler.PutNotesKey)

				// Group chats
				messengerWrite.POST("/messenger/groups", messengerHandler.CreateGroupConversation)
				messengerWrite.PUT("/messenger/groups/:id", messengerHandler.UpdateGroup)
				messengerWrite.POST("/messenger/groups/:id/members", messengerHandler.AddGroupMembers)
				messengerWrite.DELETE("/messenger/groups/:id/members/:userId", messengerHandler.RemoveGroupMember)
				messengerRead.GET("/messenger/groups/:id/members", messengerHandler.GetGroupMembers)

				// -- GomoSub text channels (chat) --
				// Separate budget namespace: chatty members must not drain the
				// personal-messenger limit (or vice versa). Env-tunable without a
				// rebuild:
				//   CHANNELCHAT_RATE_LIMIT_READ  (default 300) — history loads / min
				//   CHANNELCHAT_RATE_LIMIT_WRITE (default 120) — send/edit/delete / min
				chatReadLimiter := middleware.NewMessengerRateLimiterWithPrefix(redis, "gomosubchat_read",
					ogEnvLimit("CHANNELCHAT_RATE_LIMIT_READ", 300), time.Minute)
				chatWriteLimiter := middleware.NewMessengerRateLimiterWithPrefix(redis, "gomosubchat_write",
					ogEnvLimit("CHANNELCHAT_RATE_LIMIT_WRITE", 120), time.Minute)
				chatRead := protected.Group("")
				chatRead.Use(middleware.MessengerRateLimitMiddleware(chatReadLimiter))
				{
					chatRead.GET("/gomosubchat/channels/:id/messages", channelChatHandler.GetMessages)
				}
				chatWrite := protected.Group("")
				chatWrite.Use(middleware.MessengerRateLimitMiddleware(chatWriteLimiter))
				{
					chatWrite.POST("/gomosubchat/channels/:id/messages", channelChatHandler.SendMessage)
					chatWrite.PUT("/gomosubchat/channels/:id/messages/:msgId", channelChatHandler.EditMessage)
					chatWrite.DELETE("/gomosubchat/channels/:id/messages/:msgId", channelChatHandler.DeleteMessage)
				}

				// -- Stories --
				// Separate budget namespace: scrolling the rail and watching
				// stories must not drain the chat/messenger limits. Env-tunable:
				//   STORIES_RATE_LIMIT_READ  (default 300) — rail/profile/archive
				//   STORIES_RATE_LIMIT_WRITE (default 120) — publish/view/react
				storyReadLimiter := middleware.NewMessengerRateLimiterWithPrefix(redis, "stories_read",
					ogEnvLimit("STORIES_RATE_LIMIT_READ", 300), time.Minute)
				storyWriteLimiter := middleware.NewMessengerRateLimiterWithPrefix(redis, "stories_write",
					ogEnvLimit("STORIES_RATE_LIMIT_WRITE", 120), time.Minute)
				storyRead := protected.Group("")
				storyRead.Use(middleware.MessengerRateLimitMiddleware(storyReadLimiter))
				{
					storyRead.GET("/stories/rail", storiesHandler.GetRail)
					storyRead.GET("/stories/close-friends", storiesHandler.GetCloseFriends)
					storyRead.GET("/stories/user/:userId", storiesHandler.GetUserStories)
					storyRead.GET("/stories/board/:boardId", storiesHandler.GetBoardStories)
					storyRead.GET("/stories/:id", storiesHandler.GetStory)
					storyRead.GET("/stories/:id/viewers", storiesHandler.GetViewers)
				}
				storyWrite := protected.Group("")
				storyWrite.Use(middleware.MessengerRateLimitMiddleware(storyWriteLimiter))
				{
					storyWrite.POST("/stories", storiesHandler.CreateStory)
					storyWrite.PUT("/stories/close-friends", storiesHandler.PutCloseFriends)
					storyWrite.PUT("/stories/:id", storiesHandler.UpdateStory)
					storyWrite.DELETE("/stories/:id", storiesHandler.DeleteStory)
					storyWrite.POST("/stories/:id/view", storiesHandler.RecordView)
					storyWrite.PUT("/stories/:id/reaction", storiesHandler.SetReaction)
					storyWrite.DELETE("/stories/:id/reaction", storiesHandler.DeleteReaction)
				}

				// Follows: one-directional, no approval, no privacy access.
				protected.POST("/follows", friendsHandler.Follow)
				protected.DELETE("/follows/:userId", friendsHandler.Unfollow)
				protected.GET("/follows/status/:userId", friendsHandler.GetFollowStatus)

				// Friendships: explicit request → accept/reject/cancel.
				protected.GET("/friends/requests", friendsHandler.GetFriendRequests)
				protected.POST("/friends/requests", friendsHandler.SendFriendRequest)
				protected.POST("/friends/requests/:id/accept", friendsHandler.AcceptFriendRequest)
				protected.POST("/friends/requests/:id/reject", friendsHandler.RejectFriendRequest)
				protected.DELETE("/friends/requests/:id", friendsHandler.CancelFriendRequest)
				protected.DELETE("/friends/:userId", friendsHandler.RemoveFriend)
				protected.GET("/friends/status/:userId", friendsHandler.GetFriendStatus)

				// Deprecated aliases (kept for 1–2 releases for cached clients):
				// follow endpoints under the old /friends/subscribe paths.
				protected.POST("/friends/subscribe", friendsHandler.Follow)
				protected.DELETE("/friends/subscribe/:userId", friendsHandler.Unfollow)

				// Emoji packs (protected)
				protected.GET("/my-emoji-packs", emojiPacksHandler.GetMyPacks)
				protected.GET("/my-emoji-subscriptions", emojiPacksHandler.GetMySubscriptions)

				// Sticker packs (protected)
				protected.GET("/my-sticker-packs", stickerPacksHandler.GetMyPacks)
				protected.GET("/my-sticker-subscriptions", stickerPacksHandler.GetMySubscriptions)

				// Community translations — writes/votes require auth (same group as
				// friends/messenger writes).
				protected.POST("/translations", translationsHandler.SubmitTranslation)
				protected.POST("/translations/:id/vote", translationsHandler.VoteTranslation)
				protected.DELETE("/translations/:id", translationsHandler.DeleteTranslation)
			}
		}
	}

	// RPC functions
	rpc := router.Group("/api/rpc")
	{
		// Public RPC functions — anonymous callers can hammer the likes-batch,
		// recent-likers, emoji-resolve and avatar-history endpoints, so the whole
		// group carries its own rate limiter with a stricter per-IP budget than
		// the generic REST surface (guests cannot be attributed to a person, so
		// everyone on one IP shares the bucket). Authenticated requests are keyed
		// by user ID with a generous budget. OptionalAuth runs first so the
		// limiter can distinguish the two; the protected subgroup below adds the
		// strict AuthMiddleware on top.
		rpcRateLimiter := middleware.NewGlobalRateLimiterFromEnvWithPrefix(
			"rpc", redis, time.Minute,
			middleware.DefaultRateLimitPerUser, // authenticated: 900 req/min (RPC_RATE_LIMIT_PER_USER)
			120,                                // anonymous: 120 req/min per IP (RPC_RATE_LIMIT_PER_IP)
		)
		rpc.Use(middleware.OptionalAuthMiddlewareWithDB(authService, db))
		// Valid-but-expired/rotated cookies must not downgrade RPC responses to
		// guest shapes (e.g. my_vote=0 while vote_score still includes the
		// viewer's own vote). Answer 401 so the API client refreshes and retries.
		rpc.Use(middleware.RejectInvalidAuth())
		rpc.Use(middleware.GlobalRateLimitMiddleware(rpcRateLimiter))

		// Public RPC functions
		rpc.GET("/get_post_likes_count", rpcHandler.GetPostLikesCount)
		rpc.GET("/get_thread_likes_count", rpcHandler.GetThreadLikesCount)
		rpc.GET("/get_recent_post_likers", rpcHandler.GetRecentPostLikers)
		rpc.GET("/get_recent_thread_likers", rpcHandler.GetRecentThreadLikers)
		rpc.GET("/get_post_likes_batch", rpcHandler.GetPostLikesBatch)
		rpc.GET("/get_thread_votes_batch", rpcHandler.GetThreadVotesBatch)
		rpc.GET("/get_wall_post_votes_batch", rpcHandler.GetWallPostVotesBatch)
		rpc.GET("/get_post_votes_batch", rpcHandler.GetPostVotesBatch)
		rpc.GET("/get_wall_comment_votes_batch", rpcHandler.GetWallCommentVotesBatch)

		// Emoji resolve (public — guests need to render custom emojis in posts)
		rpc.POST("/resolve_emojis", emojiPacksHandler.ResolveEmojis)

		// Avatar history (public — guests see profile avatars; the handler
		// enforces private-profile privacy itself)
		rpc.POST("/get_avatar_history", rpcHandler.GetAvatarHistory)

		// GomoSub directory (public — drives the /g catalog; with a token the
		// rows carry the viewer's joined flag)
		rpc.GET("/gomosubs_directory", rpcHandler.GetGomoSubsDirectory)
		// Wall-post views (public — guests scroll walls too; the handler
		// dedupes per viewer and gates private walls itself)
		rpc.POST("/record_wall_views", rpcHandler.RecordWallViews)
		// Thread views (same public/unique-visitor contract as wall views)
		rpc.POST("/record_thread_views", rpcHandler.RecordThreadViews)
		// Feed exposure/click analytics (batched, guests deduped by viewer_key)
		rpc.POST("/record_feed_events", rpcHandler.RecordFeedEvents)

		// Protected RPC functions
		protected := rpc.Group("")
		protected.Use(middleware.AuthMiddlewareWithDB(authService, db))
		{
			protected.GET("/has_user_liked_post", rpcHandler.HasUserLikedPost)
			protected.GET("/has_user_liked_thread", rpcHandler.HasUserLikedThread)
			protected.GET("/get_user_likes_given_count", rpcHandler.GetUserLikesGivenCount)
			protected.GET("/get_user_likes_received_count", rpcHandler.GetUserLikesReceivedCount)
			protected.GET("/get_user_thread_likes_given_count", rpcHandler.GetUserThreadLikesGivenCount)
			protected.GET("/get_user_thread_likes_received_count", rpcHandler.GetUserThreadLikesReceivedCount)
			protected.GET("/get_user_post_likes_received_timestamps", rpcHandler.GetUserPostLikesReceivedTimestamps)
			protected.GET("/get_user_thread_likes_received_timestamps", rpcHandler.GetUserThreadLikesReceivedTimestamps)
			protected.GET("/get_user_thread_reply_timestamps", rpcHandler.GetUserThreadReplyTimestamps)
			protected.GET("/toggle_wall_post_pin", rpcHandler.ToggleWallPostPin)
			protected.POST("/delete_avatar_from_history", rpcHandler.DeleteAvatarFromHistory)

			// GomoSub RPC functions
			protected.POST("/create_gomosub", rpcHandler.CreateGomoSub)
			protected.GET("/get_board_user_permissions", rpcHandler.GetBoardUserPermissions)

			// Sidebar unread markers: last activity per readable channel (auth
			// required — private channels are filtered by read access)
			protected.GET("/get_gomosub_channel_activity", rpcHandler.GetGomoSubChannelActivity)

			// GomoSub moderation (Discord-like kick/ban/timeout + ban list)
			protected.POST("/gomosub_kick", rpcHandler.KickMember)
			protected.POST("/gomosub_ban", rpcHandler.BanMember)
			protected.POST("/gomosub_unban", rpcHandler.UnbanMember)
			protected.POST("/gomosub_timeout", rpcHandler.TimeoutMember)
			protected.POST("/gomosub_untimeout", rpcHandler.UntimeoutMember)
			protected.GET("/gomosub_bans", rpcHandler.ListBans)
			protected.GET("/gomosub_audit_log", rpcHandler.ListAuditLog)
			protected.GET("/gomosub_members", rpcHandler.ListGomoSubMembers)

			// Thread/Post RPC functions
			protected.POST("/create_thread", rpcHandler.CreateThreadRPC)
			protected.POST("/create_post", rpcHandler.CreatePostRPC)

		}
	}

	// Federation routes
	federation := router.Group("/federation")
	{
		federation.GET("/users/:identifier", func(c *gin.Context) {
			// identifier format: username@domain
			c.JSON(501, gin.H{"error": "Not implemented yet"})
		})
		federation.GET("/gomosubs/:slug", func(c *gin.Context) {
			c.JSON(501, gin.H{"error": "Not implemented yet"})
		})
		federation.GET("/servers", func(c *gin.Context) {
			c.JSON(501, gin.H{"error": "Not implemented yet"})
		})
	}

	// Storage routes - simple stub for frontend
	storage := router.Group("/storage/v1")
	{
		storagePublic := storage.Group("")
		{
			// Keep public buckets anonymous, but put the private uploads auth
			// check in Gin's middleware chain rather than invoking middleware from
			// inside the object handler. This preserves the normal c.Next() order.
			storagePublic.GET("/object/:bucket/*key", func(c *gin.Context) {
				bucket := c.Param("bucket")
				if bucket == "uploads" || bucket == "wall" || bucket == "stories" {
					if !middleware.AuthenticateRequest(c, authService, db) {
						return
					}
					if bucket == "stories" {
						// Story bytes are as private as the story itself. The key is
						// <authorID>/<random>.<ext>; resolve the story that references
						// it and apply its audience rule (storyaccess.CanViewStory).
						// Found=false means the object is not attached yet (the
						// upload→preview window) or the key is guessed: only the
						// uploader's own namespace may be read then.
						key := strings.TrimPrefix(c.Param("key"), "/")
						viewerID := ""
						if claimsValue, ok := c.Get("claims"); ok {
							if claims, ok2 := claimsValue.(*auth.Claims); ok2 && claims != nil {
								viewerID = claims.UserID
							}
						}
						uploaderID := key
						if idx := strings.Index(uploaderID, "/"); idx > 0 {
							uploaderID = uploaderID[:idx]
						}
						if viewerID == "" || uploaderID == "" {
							c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
							return
						}
						found, allowed := storyaccess.StoryMediaAccess(db, viewerID, key)
						if found {
							if !allowed {
								// Abort, not just return: the next handler in the
								// chain would otherwise still stream the object
								// after the 403.
								c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Access denied"})
								return
							}
						} else if uploaderID != viewerID {
							c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Access denied"})
							return
						}
					}
					if bucket == "wall" {
						// Wall media keys are <uploaderID>/<random>.<ext> — the prefix is
						// the UPLOADER's id, not necessarily the wall owner's (a user can
						// post with an image on another user's wall). Serve the object
						// only when the caller may view the wall the attachment was
						// actually published on: owner, non-private profile, or mutual
						// friend — the same predicate as the wall read path. The wall
						// owner is resolved from the posts that reference the attachment
						// (image_url / attachments JSONB); the uploader gate is only the
						// fallback for orphaned or guessed keys.
						key := strings.TrimPrefix(c.Param("key"), "/")
						ownerID := key
						if idx := strings.Index(ownerID, "/"); idx > 0 {
							ownerID = ownerID[:idx]
						}
						viewerID := ""
						if claimsValue, ok := c.Get("claims"); ok {
							if claims, ok2 := claimsValue.(*auth.Claims); ok2 && claims != nil {
								viewerID = claims.UserID
							}
						}
						if ownerID == "" || viewerID == "" {
							c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Access denied"})
							return
						}
						// found is load-bearing: once an uploader-authored post references
						// the key, only that post's wall visibility matters — the uploader
						// gate must NOT be consulted (it would re-leak files a public
						// uploader placed on a private wall). The uploader gate applies
						// only to keys no legitimate post references (orphans/guessing).
						found, allowed := privacy.WallAttachmentAccess(db, viewerID, ownerID, key)
						if found {
							// A referencing post exists: WallAttachmentAccess already
							// applied the shared wall-visibility rule, so CanViewWall
							// would be a second, redundant query on every authorized
							// wall image. Deny only when the referencing wall is hidden.
							if !allowed {
								c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Access denied"})
								return
							}
						} else {
							// Fallback for orphaned/guessed keys: the uploader gate applies
							// only to keys no legitimate post references. The wall-visibility
							// rule lives in privacy.CanViewWall; DB errors fail closed but
							// are logged so an outage is not mistaken for a plain 403.
							canViewWall, err := privacy.CanViewWall(db, viewerID, ownerID)
							if err != nil {
								logsafe.Printf("[storage] wall visibility check failed for viewer=%s owner=%s: %v", viewerID, ownerID, err)
							}
							if !canViewWall {
								c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Access denied"})
								return
							}
						}
					}
				}
				c.Next()
			}, func(c *gin.Context) {
				if storageHandler == nil {
					bucket := c.Param("bucket")
					key := c.Param("key")
					if bucket == "post-images" && strings.Contains(key, "avatar") {
						c.Header("Content-Type", "image/svg+xml")
						c.Header("Cache-Control", "public, max-age=3600")
						c.Header("Content-Security-Policy", "sandbox")
						c.String(http.StatusOK, stor.AvatarPlaceholderSVG)
						return
					}
					c.JSON(http.StatusNotImplemented, gin.H{"success": false, "error": "Storage not available"})
					return
				}
				storageHandler.ServeObject(c)
			})
		}

		storageProtected := storage.Group("")
		storageProtected.Use(middleware.AuthMiddlewareWithDB(authService, db))
		{
			// Server-side upload: browser sends file to backend, backend uploads to Garage.
			// Avoids CORS/S3-signature issues with direct browser-to-Garage upload.
			storageProtected.POST("/upload", middleware.UploadRateLimitMiddleware(uploadRateLimiter), func(c *gin.Context) {
				if storageHandler == nil {
					c.JSON(http.StatusNotImplemented, gin.H{"success": false, "error": "Storage not available"})
					return
				}
				storageHandler.UploadFileWithKey(c)
			})

			// Delete object: backend removes file from Garage (S3 DeleteObject).
			storageProtected.DELETE("/object/:bucket/*key", func(c *gin.Context) {
				if storageHandler == nil {
					c.JSON(http.StatusNotImplemented, gin.H{"success": false, "error": "Storage not available"})
					return
				}
				storageHandler.DeleteFile(c)
			})
		}
	}

	// OAuth 2.0 + OpenID Connect endpoints
	// OAuth 2.0 + OpenID Connect endpoints
	// GET /oauth/authorize - if Authorization header is present, process normally.
	// If not (external app redirects the browser), redirect to the frontend consent page.
	oauthGroup := router.Group("/oauth")
	{
		// GET /oauth/authorize
		oauthGroup.GET("/authorize", func(c *gin.Context) {
			authHeader := c.GetHeader("Authorization")
			if authHeader == "" {
				// No auth header — redirect to frontend consent page
				// The frontend will add the Authorization header and call this endpoint
				frontendURL := os.Getenv("FRONTEND_URL")
				if frontendURL == "" {
					if domain := os.Getenv("DOMAIN"); domain != "" && domain != "localhost" {
						frontendURL = "http://" + domain
					} else {
						frontendURL = "http://localhost:8081"
					}
				}
				consentURL := frontendURL + "/oauth/consent?" + c.Request.URL.RawQuery
				logsafe.Printf("Redirecting to consent page: %s", consentURL)
				c.Redirect(http.StatusTemporaryRedirect, consentURL)
				return
			}
			// Auth header present — apply middleware and process
			middleware.AuthMiddleware(authService)(c)
			if !c.IsAborted() {
				oauthHandler.Authorize(c)
			}
		})
		// POST /oauth/token - exchanges code for tokens (no auth, uses client_secret)
		oauthGroup.POST("/token", middleware.OAuthTokenRateLimitMiddleware(oauthRateLimiter), oauthHandler.Token)
		// POST /oauth/revoke - revokes a token
		oauthGroup.POST("/revoke", middleware.OAuthRevokeRateLimitMiddleware(oauthRateLimiter), oauthHandler.Revoke)
		// POST /oauth/introspect - token introspection (RFC 7662)
		oauthGroup.POST("/introspect", oauthHandler.Introspect)
		// GET /oauth/userinfo - requires OAuth Bearer token
		oauthGroup.GET("/userinfo", handlers.OAuthBearerMiddleware(oauthService), oauthHandler.UserInfo)
		// GET /oauth/app-info - public app info for consent page
		oauthGroup.GET("/app-info", oauthHandler.AppInfo)
	}

	// OpenID Connect discovery
	router.GET("/.well-known/openid-configuration", oauthHandler.OpenIDConfiguration)
	router.GET("/.well-known/jwks.json", oauthHandler.JWKS)

	// Dev dashboard config (no auth needed)
	api.GET("/dev-dashboard/config", devDashboardHandler.GetConfig)

	// Developer panel (protected by auth middleware)
	dev := api.Group("/developer")
	dev.Use(middleware.AuthMiddleware(authService))
	{
		dev.GET("/apps", devHandler.ListApps)
		dev.POST("/apps", devHandler.CreateApp)
		dev.GET("/apps/:id", devHandler.GetApp)
		dev.PUT("/apps/:id", devHandler.UpdateApp)
		dev.DELETE("/apps/:id", devHandler.DeleteApp)
		dev.POST("/apps/:id/regenerate-secret", devHandler.RegenerateSecret)
		dev.GET("/apps/:id/tokens", devHandler.ListTokens)
		dev.POST("/apps/:id/revoke-user-tokens", devHandler.RevokeUserTokens)
	}

	// Bot management
	botsHandler := handlers.NewBotsHandler(db)
	botsHandler.SetSearchIndexer(searchIndexer)

	bots := api.Group("/bots")
	bots.Use(middleware.AuthMiddleware(authService))
	{
		bots.GET("", botsHandler.ListBots)
		bots.POST("", botsHandler.CreateBot)
		bots.GET("/:id", botsHandler.GetBot)
		bots.PUT("/:id", botsHandler.UpdateBot)
		bots.DELETE("/:id", botsHandler.DeleteBot)
		bots.POST("/:id/toggle", botsHandler.ToggleBot)
		bots.POST("/:id/regenerate-token", botsHandler.RegenerateToken)
	}

	// Bot API v2.0 (token auth: Authorization: Bearer gomo6_bot_...)
	botAPIHandler := botapi.NewHandler(botsService, messengerHandler)
	botAPIHandler.SetDropsService(botDropsService)
	botAPI := api.Group("/bot")
	botAPI.Use(middleware.BotAuthMiddleware(db, redis))
	{
		botAPI.GET("/file/:file_id", botAPIHandler.DownloadFile)
		botAPI.GET("/:method", botAPIHandler.Handle)
		botAPI.POST("/:method", botAPIHandler.Handle)
	}

	// WitchHutBot management API (BotFather-like first-party bot).
	witchUsername := os.Getenv("WITCHHUT_BOT_USERNAME")
	if witchUsername == "" {
		witchUsername = "witchhutbot"
	}
	witchHutHandler := handlers.NewWitchHutHandler(systemDB, botsService, searchIndexer)
	witchHutHandler.SetStorage(storageClient)
	witchHut := api.Group("/witchhut")
	witchHut.Use(middleware.BotAuthMiddleware(db, redis), handlers.RequireBotUsername(witchUsername))
	{
		witchHut.GET("/bots", witchHutHandler.ListBots)
		witchHut.POST("/bots", witchHutHandler.CreateBot)
		witchHut.GET("/bots/:id", witchHutHandler.GetBot)
		witchHut.PUT("/bots/:id", witchHutHandler.UpdateBot)
		witchHut.DELETE("/bots/:id", witchHutHandler.DeleteBot)
		witchHut.POST("/bots/:id/toggle", witchHutHandler.ToggleBot)
		witchHut.POST("/bots/:id/regenerate-token", witchHutHandler.RegenerateToken)
		witchHut.PUT("/bots/:id/commands", witchHutHandler.SetCommands)
		witchHut.PUT("/bots/:id/menu-button", witchHutHandler.SetMenuButton)
		witchHut.PUT("/bots/:id/webapp-domains", witchHutHandler.SetWebAppDomains)
		witchHut.POST("/bots/:id/avatar", witchHutHandler.SetAvatar)
	}

	// Integrations (Spotify, etc.)
	integrationsHandler := handlers.NewIntegrationsHandler(db)
	integrationsHandler.SetWebSocketHub(wsHub)
	integrationsHandler.SetRedis(redis)
	integrationsHandler.SetAchievementEngine(achEngine)

	integrationsGroup := api.Group("/integrations")
	{
		// Spotify — public now-playing endpoint
		integrationsGroup.GET("/spotify/now-playing/:user_id", integrationsHandler.GetSpotifyNowPlaying)

		// Spotify OAuth callback — no auth, receives redirect from Spotify
		integrationsGroup.GET("/spotify/callback", integrationsHandler.SpotifyCallback)

		// Protected endpoints (require auth)
		integrationsProtected := integrationsGroup.Group("")
		integrationsProtected.Use(middleware.AuthMiddleware(authService))
		{
			integrationsProtected.GET("/spotify/auth-url", integrationsHandler.GetSpotifyAuthURL)
			integrationsProtected.GET("/spotify/status", integrationsHandler.GetSpotifyStatus)
			integrationsProtected.GET("/spotify/me/state", integrationsHandler.GetSpotifyPlayerState)
			integrationsProtected.DELETE("/spotify/disconnect", integrationsHandler.DisconnectSpotify)
		}
	}

	// WebSocket endpoint — auth via first message, not URL query string.
	if wsHandler != nil {
		router.GET("/ws", wsHandler.HandleWebSocket)

		// Debug endpoint for online users count. M7 (security audit): the raw
		// list of online user IDs is global presence data, so it is gated to
		// platform admins instead of every authenticated user.
		router.GET("/ws/stats", middleware.AuthCacheMiddleware(authService, redis), adminOnlyMiddleware(db), wsHandler.GetOnlineUsers)
	}

	// ── Social previews (Open Graph) ────────────────────────────────────────
	// The SPA cannot provide OG tags for deep links (Telegram, WhatsApp, X,
	// Reddit, Discord, Slack, VK, … fetch them without executing JS). Caddy
	// routes social-crawler requests to this backend; the NoRoute fallback
	// renders a full HTML page with per-content OG/Twitter meta tags.
	ogHandler := socialpreview.New(db)
	// Crawler requests are anonymous by nature, so both surfaces are guarded
	// by per-IP budgets (fail open without Redis): the page renderer and the
	// wall image proxy each run 1–2 indexed DB queries per request and would
	// otherwise be a cheap way to load the database (guessed keys, repeated
	// fetches). Every crawler request that reaches content resolution — even
	// ones that 404 after the DB lookup — consumes the renderer's budget (the
	// limiter runs inside Render, before resolve). Budgets are env-tunable:
	//   OG_RATE_LIMIT_PER_MIN       (default 120) — OG page renders / min / IP
	//   OG_IMAGE_RATE_LIMIT_PER_MIN (default 240) — wall preview images / min / IP
	ogPageLimiter := middleware.NewAuthRateLimiterWithPrefix("og", redis, ogEnvLimit("OG_RATE_LIMIT_PER_MIN", 120), time.Minute)
	ogImageLimiter := middleware.NewAuthRateLimiterWithPrefix("ogimg", redis, ogEnvLimit("OG_IMAGE_RATE_LIMIT_PER_MIN", 240), time.Minute)
	ogHandler.SetRateLimiter(ogPageLimiter)
	router.NoRoute(ogHandler.Render)

	// Public proxy for the private `wall` bucket, used as the og:image source
	// for shared wall posts. Crawlers have no session, so the image cannot go
	// through the authenticated /storage/v1/object/wall path. Access is gated
	// by the same predicate as the wall read path, evaluated anonymously: only
	// images referenced by wall posts on publicly visible walls are served —
	// private walls stay unreadable even when the key is known.
	router.GET("/og/wall/*key", middleware.IPRateLimitMiddleware(ogImageLimiter), func(c *gin.Context) {
		key := strings.TrimPrefix(c.Param("key"), "/")
		if key == "" || storageHandler == nil {
			c.Status(http.StatusNotFound)
			return
		}
		uploaderID := key
		if idx := strings.Index(uploaderID, "/"); idx > 0 {
			uploaderID = uploaderID[:idx]
		}
		found, allowed := privacy.WallAttachmentAccess(db, "", uploaderID, key)
		if !found || !allowed {
			c.Status(http.StatusNotFound)
			return
		}
		// Rewrite the params so the existing ServeObject streams the object
		// (Range support, safe Content-Type headers, caching) unchanged.
		c.Params = gin.Params{
			{Key: "bucket", Value: "wall"},
			{Key: "key", Value: key},
		}
		storageHandler.ServeObject(c)
	})

	// Achievements: mirror the catalog into the DB and recompute groups whose
	// definitions changed since the last boot (change detection by hash).
	// Sync is fast (a few upserts) and runs before serving; the recompute of
	// dirty groups is heavier, so it happens in the background.
	if _, err := achEngine.Sync(context.Background()); err != nil {
		log.Printf("[Achievements] catalog sync failed: %v", err)
	} else {
		go achEngine.RecomputeDirty(context.Background())
	}

	// Rarity (owner-share percentages for the award cards) and automatic
	// award issuance run hourly. Both are idempotent best-effort passes;
	// failures are logged inside the loops.
	go achEngine.RarityLoop(context.Background(), time.Hour)
	go achEngine.AutoAwardLoop(context.Background(), time.Hour)

	// One-time full backfill: after a catalog rework (or a fresh DB) everyone's
	// progress is recomputed from live data — old rows that don't match the new
	// catalog are dropped and counters are seeded from the real source tables,
	// so unlocks appear immediately instead of after the next action. Guarded by
	// a Redis marker so it only runs once per Redis lifetime; on a fresh DB the
	// backfill also populates the user_achievement_counters table. The pass
	// itself streams users in keyset pages (see RecomputeAll), so memory stays
	// flat and a restart stops it cleanly; per-user recompute is idempotent, so
	// an interrupted pass converges on the next run or lazily via live events.
	if redis != nil {
		backfillKey := "achievements:backfill:v6"
		claimed, err := redis.SetNX(context.Background(), backfillKey, "1", 0).Result()
		if err == nil && claimed {
			go func() {
				achEngine.RecomputeAll(context.Background())
			}()
		} else if err != nil {
			log.Printf("[Achievements] backfill marker check failed: %v", err)
		}
	}
}

// moderationReadMiddleware allows helpers, moderators and admins — anyone who
// may READ the moderation surface (queue, user cards, activity, audit, stats).
// Helpers triage by reading; acting still requires moderatorOrAdminMiddleware.
func moderationReadMiddleware(db *sql.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		claimsValue, exists := c.Get("claims")
		claims, ok := claimsValue.(*auth.Claims)
		if !exists || !ok || claims == nil || claims.UserID == "" {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Not authenticated"})
			c.Abort()
			return
		}
		allowed, err := authz.HasModerationReadAccess(c.Request.Context(), db, claims.UserID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Role check failed"})
			c.Abort()
			return
		}
		if !allowed {
			c.JSON(http.StatusForbidden, gin.H{"error": "Moderation access required"})
			c.Abort()
			return
		}
		c.Next()
	}
}

// moderatorOrAdminMiddleware rejects the request unless the authenticated user
// holds the platform 'moderator' or 'admin' role. Gates the moderation queue
// and triage endpoints (reports carry reporter identities).
func moderatorOrAdminMiddleware(db *sql.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		claimsValue, exists := c.Get("claims")
		claims, ok := claimsValue.(*auth.Claims)
		if !exists || !ok || claims == nil || claims.UserID == "" {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Not authenticated"})
			c.Abort()
			return
		}
		ok, err := authz.IsModerator(c.Request.Context(), db, claims.UserID)
		if err != nil || !ok {
			c.JSON(http.StatusForbidden, gin.H{"error": "Moderator access required"})
			c.Abort()
			return
		}
		c.Next()
	}
}

// adminOnlyMiddleware rejects the request unless the authenticated user holds
// the platform 'admin' role. Used to gate ops/debug endpoints such as /ws/stats
// that would otherwise expose global presence data to every user.
func adminOnlyMiddleware(db *sql.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		claimsValue, exists := c.Get("claims")
		claims, ok := claimsValue.(*auth.Claims)
		if !exists || !ok || claims == nil || claims.UserID == "" {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "Not authenticated"})
			c.Abort()
			return
		}
		ok, err := authz.IsAdmin(c.Request.Context(), db, claims.UserID)
		if err != nil || !ok {
			c.JSON(http.StatusForbidden, gin.H{"error": "Admin access required"})
			c.Abort()
			return
		}
		c.Next()
	}
}

// ogEnvLimit reads an integer env var for the OG preview rate budgets,
// falling back to def when unset or invalid.
func ogEnvLimit(name string, def int) int {
	if v := os.Getenv(name); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return def
}

// ─── Universal CRUD route generation ────────────────────────────────────────

// registerGenericTableRoutes generates every generic CRUD route from the
// declarative table registry (crudengine.GenericTables). The registry is the
// single source of truth for which tables exist and how they are routed — the
// handler allow-list (UniversalHandler.HandleTableRequest), the read/write
// deny lists and the ownership/visibility scopes all read the same entries, so
// a table can never be routable without being allow-listed, and adding a table
// is a one-line registry change instead of ~8 coordinated edits.
//
// Group semantics:
//   - guest:     OptionalAuth — claims when present, anonymous allowed. Carries
//     the viewer-keyed data cache and the global rate limiter.
//   - protected: AuthCacheMiddleware + CSRF.
//   - rls:       the authenticated group with the RLS middleware chain (the
//     no-op RLSSetConfigMiddleware) — used by the emoji tables.
func registerGenericTableRoutes(guest, protected, rls *gin.RouterGroup, handler func(*gin.Context)) {
	for _, meta := range crudengine.GenericTables() {
		base := "/" + meta.Name

		// Reads (GET + optional wildcard) on the group the table declares.
		switch meta.ReadAccess {
		case crudengine.GuestRead:
			guest.GET(base, handler)
			if meta.ReadWildcard {
				guest.GET(base+"/*path", handler)
			}
		case crudengine.ProtectedRead:
			protected.GET(base, handler)
			if meta.ReadWildcard {
				protected.GET(base+"/*path", handler)
			}
		}

		// Writes on the group the table declares (default: the CSRF-protected
		// generic group; emoji tables go through the RLS group).
		for _, route := range meta.Writes {
			target := protected
			if meta.WriteGroup == crudengine.RLSWrite {
				target = rls
			}
			target.Handle(route.Method, base, handler)
			if route.Wildcard {
				target.Handle(route.Method, base+"/*path", handler)
			}
		}
	}
}
