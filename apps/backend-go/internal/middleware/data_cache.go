package middleware

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/bg"
	"github.com/redis/go-redis/v9"
)

// DefaultDataCacheTTL is the default TTL for data cache entries (2 minutes).
const DefaultDataCacheTTL = 2 * time.Minute

// cacheWrites bounds the goroutines that persist cache entries. Caching is
// best-effort: a saturated pool drops the write (the next request re-caches)
// instead of spawning one goroutine per cacheable response.
var cacheWrites = bg.New("cache-write", 4, 1024)

// cacheTTLByPath returns a differentiated TTL based on the request path:
// - 30s for threads/posts (frequently updated content)
// - 5min for boards/profiles (rarely changed)
// - 2min default for everything else
func cacheTTLByPath(path string, defaultTTL time.Duration) time.Duration {
	// Threads and posts: short TTL — content changes frequently
	if strings.Contains(path, "/threads") || strings.Contains(path, "/posts") {
		return 30 * time.Second
	}
	// Unified feed: same short TTL — mixes fresh threads and wall posts, so a
	// stale feed would hide brand-new content for minutes.
	if strings.Contains(path, "/feed") {
		return 30 * time.Second
	}
	// Profile walls embed interaction counts (likes/comments/reposts) that
	// change on every interaction — short TTL as a safety net on top of the
	// write-path invalidation in crud.go.
	if strings.Contains(path, "/profile_wall_") {
		return 30 * time.Second
	}
	// Boards and profiles: medium TTL — rarely change but must reflect updates quickly
	if strings.Contains(path, "/boards") || strings.Contains(path, "/profiles") {
		return 30 * time.Second
	}
	return defaultTTL
}

func DataCacheMiddleware(redisClient *redis.Client, ttl time.Duration) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Only cache GET requests
		if c.Request.Method != "GET" {
			c.Next()
			return
		}

		// Admin / dev-dashboard reads are live management views: never serve a
		// cached snapshot (a freshly saved gift/layer/chance must show up on the
		// very next request), and never let the browser keep its own copy either.
		if strings.HasPrefix(c.Request.URL.Path, "/api/v1/admin") {
			c.Header("Cache-Control", "no-store")
			c.Next()
			return
		}

		// Upgrade options are live management data (models/chances change in
		// the dev panel), so they skip the server cache entirely.
		if strings.HasPrefix(c.Request.URL.Path, "/api/v1/gifts") {
			c.Header("Cache-Control", "no-store")
			c.Next()
			return
		}
		// Gift catalog / user gifts are cached in Redis and explicitly evicted
		// by every gift write path; keep the browser out of the loop so the
		// refetch after a write always reaches the invalidation check.
		if strings.HasPrefix(c.Request.URL.Path, "/api/v1/gift_catalog") ||
			strings.HasPrefix(c.Request.URL.Path, "/api/v1/user_gifts") {
			c.Header("Cache-Control", "no-store")
		}

		// Skip if Redis is not available
		if redisClient == nil {
			c.Next()
			return
		}

		// Skip caching for achievements endpoints — they must be real-time
		if strings.Contains(c.Request.URL.Path, "achievements") {
			c.Next()
			return
		}

		// Quest progress must be real-time: an unlock writes user_achievements
		// and notifies over WS instantly, but a cached progress snapshot would
		// keep hiding the new level (and its claim button) for the whole TTL.
		// Claims and chest opens mutate quest_claims/quest_chests with no
		// write-path invalidation, so caching this endpoint is never safe.
		if strings.Contains(c.Request.URL.Path, "/quests") {
			c.Next()
			return
		}

		// Translation proposals can change after every submit/vote/delete. There
		// is no generic CRUD write path to invalidate their GET cache, so caching
		// this endpoint would keep the runtime catalog stale for the full TTL.
		if strings.Contains(c.Request.URL.Path, "/translations") {
			c.Next()
			return
		}

		// Skip caching for notifications — user_id comes from auth claims, not query params,
		// so the cache key would collide across different users and invalidation would never match.
		if strings.Contains(c.Request.URL.Path, "notifications") {
			c.Next()
			return
		}

		// Skip caching for messenger endpoints — they must be real-time
		// Caching causes multi-minute delays in message delivery and conversation updates
		if strings.Contains(c.Request.URL.Path, "messenger") {
			c.Next()
			return
		}

		// ActiEye is personal, real-time data (the gradient shifts with every
		// action the owner takes) and the response is already viewer-bound —
		// caching it would serve a stale eye for the whole TTL.
		if strings.Contains(c.Request.URL.Path, "actieye") {
			c.Next()
			return
		}

		// Skip caching for gomosub text-channel chat — same realtime contract as
		// the messenger. History GETs must reflect every freshly sent message, and
		// writes have no generic CRUD invalidator (channel_messages is not in the
		// registry), so a cached page would serve stale/empty snapshots for the
		// whole TTL — exactly what a reload after sending messages would hit.
		if strings.Contains(c.Request.URL.Path, "gomosubchat") {
			c.Next()
			return
		}

		// Activity Pass is personal and real-time: XP accrues from the activity
		// ledger and daily-claim hooks, and claims/chest opens mutate custom
		// tables with no generic write-path invalidation. A cached /pass/me
		// would show stale XP, level and claim buttons for the whole TTL.
		if strings.HasPrefix(c.Request.URL.Path, "/api/v1/pass") {
			// Also tell browsers/proxies not to cache personal pass state:
			// stale available/claimed tiles after a claim were observed.
			c.Header("Cache-Control", "no-store")
			c.Next()
			return
		}

		// Profile summaries carry the live Activity Pass level shown left of the
		// nickname. A cached summary would keep a freshly reached level stale for
		// the whole TTL even after the client invalidates and refetches on the
		// progress_updated hint, so this endpoint stays live.
		if strings.HasPrefix(c.Request.URL.Path, "/api/v1/profiles/summary") {
			c.Header("Cache-Control", "no-store")
			c.Next()
			return
		}

		// Skip caching for drops endpoints — must reflect immediate balance changes and be per-user
		path := c.Request.URL.Path
		if strings.HasPrefix(path, "/api/v1/drops/wallet") ||
			strings.HasPrefix(path, "/api/v1/drops/history") ||
			strings.HasPrefix(path, "/api/v1/drops/users/search") ||
			strings.HasPrefix(path, "/api/v1/drops/bot-payments") ||
			strings.HasPrefix(path, "/api/v1/user/drops") {
			c.Header("Cache-Control", "no-store")
			c.Next()
			return
		}

		// Moderation must be immediately consistent. The queue, the user cards and
		// the activity log are read right after an action (apply a sanction, add a
		// note, resolve a report), so a cached copy is always wrong: a moderator
		// saw "Санкций не было" for two minutes after issuing a warning. The
		// surface is moderator-only and low-traffic, so nothing is lost by not
		// caching it at all.
		if strings.HasPrefix(path, "/api/v1/moderation") ||
			strings.HasPrefix(path, "/api/v1/tickets") {
			c.Next()
			return
		}

		// Stories are per-viewer, time-sensitive and mutated through custom
		// endpoints (publish / delete / view / react) that have no generic CRUD
		// invalidation. A cached GET resurrected a deleted slide for the whole
		// TTL: the player refetched the list right after delete and got the
		// pre-delete snapshot back.
		if strings.HasPrefix(path, "/api/v1/stories") {
			c.Next()
			return
		}

		// Skip caching for the viewing history / favorites — per-viewer, change
		// on every action, and their writes have no generic CRUD invalidator
		// (the endpoints are custom, not registry tables).
		if strings.HasPrefix(path, "/api/v1/history") ||
			strings.HasPrefix(path, "/api/v1/favorites") ||
			strings.HasPrefix(path, "/api/v1/sidebar_tabs") ||
			strings.HasPrefix(path, "/api/v1/user/settings") {
			c.Next()
			return
		}

		// Presence-bearing reads (profiles with online/last_seen, user status,
		// online list, bulk status) are backed by the live Redis presence store.
		// Caching them made a user who just came online look offline for the
		// whole TTL — and the profile page's own row is exactly what paints the
		// presence dot before the first WebSocket snapshot arrives. Status is
		// cheap (one Redis pipeline), so these endpoints bypass the data cache.
		isPresencePath := path == "/api/v1/profiles" ||
			path == "/api/v1/users/online" ||
			path == "/api/v1/users/status/bulk" ||
			(strings.HasPrefix(path, "/api/v1/users/") && strings.HasSuffix(path, "/status")) ||
			(strings.HasPrefix(path, "/api/v1/profiles/") &&
				!strings.HasPrefix(path, "/api/v1/profiles/summary") &&
				!strings.HasPrefix(path, "/api/v1/profiles/search") &&
				!strings.HasPrefix(path, "/api/v1/profiles/mentions"))
		if isPresencePath {
			c.Next()
			return
		}

		// Determine TTL based on path (threads/posts=30s, boards/profiles=5min)
		effectiveTTL := cacheTTLByPath(c.Request.URL.Path, ttl)

		// Build cache key from path, query params AND the viewer identity.
		// Responses to authenticated endpoints (profile walls, friends, privacy
		// settings, likes, reposts, subscriptions) depend on WHO is asking: a wall
		// filtered for a friend is different from the same wall filtered for a
		// stranger, and an anonymous visitor must never receive a cache entry that
		// was populated by an authenticated user. The claims are populated by
		// OptionalAuthMiddleware, which MUST run before this middleware (routes.go).
		viewer := "anon"
		if claimsValue, ok := c.Get("claims"); ok {
			if claims, ok2 := claimsValue.(*auth.Claims); ok2 && claims != nil && claims.UserID != "" {
				viewer = claims.UserID
			}
		}
		cacheKey := fmt.Sprintf("data:%s?%s|viewer=%s", c.Request.URL.Path, c.Request.URL.RawQuery, viewer)

		// Try to get cached response
		ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
		defer cancel()

		cachedData, err := redisClient.Get(ctx, cacheKey).Result()
		if err == nil && cachedData != "" {
			// Cache hit - return cached response
			var response map[string]interface{}
			if err := json.Unmarshal([]byte(cachedData), &response); err == nil {
				c.Header("X-Cache", "HIT")
				c.JSON(200, response)
				c.Abort()
				return
			}
		}

		// Cache miss - continue to handler
		c.Header("X-Cache", "MISS")

		// Store cache key in context for potential invalidation later
		c.Set("cache_key", cacheKey)

		// Capture response
		writer := &responseWriter{
			ResponseWriter: c.Writer,
			body:           []byte{},
		}
		c.Writer = writer

		c.Next()

		// Cache successful responses in background
		// Don't cache empty arrays or very small responses (likely empty results)
		if c.Writer.Status() == 200 && len(writer.body) > 10 {
			// Check if response is an empty array []
			bodyStr := string(writer.body)
			if bodyStr != "[]" && bodyStr != "{\"data\":[]}" {
				// Detach from the request: the middleware returns before this
				// runs, and the body buffer would otherwise be reused.
				payload := append([]byte(nil), writer.body...)
				cacheWrites.Go(func() {
					ctx, cancel := context.WithTimeout(context.Background(), 1*time.Second)
					defer cancel()

					if err := redisClient.Set(ctx, cacheKey, payload, effectiveTTL).Err(); err != nil {
						log.Printf("[DataCache] Failed to cache response: %v", err)
					}
				})
			}
		}
	}
}

// responseWriter captures response body for caching
type responseWriter struct {
	gin.ResponseWriter
	body []byte
}

func (w *responseWriter) Write(b []byte) (int, error) {
	w.body = append(w.body, b...)
	return w.ResponseWriter.Write(b)
}
