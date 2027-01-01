package middleware

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/bots"
	"github.com/redis/go-redis/v9"
)

// BotAuthMiddleware authenticates a bot token for the dedicated Bot API routes.
// It sets bot_* context values (not "claims"): bot tokens cannot use generic
// user handlers, they only reach Bot API methods.
func BotAuthMiddleware(db *sql.DB, redisClients ...*redis.Client) gin.HandlerFunc {
	var rdb *redis.Client
	if len(redisClients) > 0 {
		rdb = redisClients[0]
	}
	limit := 600
	if raw := strings.TrimSpace(os.Getenv("BOT_API_RATE_LIMIT_PER_MINUTE")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	return func(c *gin.Context) {
		c.Header("X-Gomo6-Bot-Api-Version", bots.APIVersion)
		fail := func(desc string) {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"ok": false, "error_code": http.StatusUnauthorized, "description": desc,
			})
		}
		authHeader := c.GetHeader("Authorization")
		parts := strings.Fields(authHeader)
		if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
			fail("Unauthorized")
			return
		}
		rawToken := parts[1]
		if !strings.HasPrefix(rawToken, "gomo6_bot_") {
			fail("Unauthorized")
			return
		}
		h := sha256.Sum256([]byte(rawToken))
		tokenHash := hex.EncodeToString(h[:])

		var botID, ownerID, userID, username, displayName, description, shortDescription, webhookURL string
		var allowedRaw []byte
		var lastUpdateID int64
		var isActive bool
		err := db.QueryRow(`
			SELECT b.id, b.owner_id, b.user_id, b.username, COALESCE(b.display_name, ''),
			       COALESCE(b.description, ''), COALESCE(b.short_description, ''), COALESCE(b.webhook_url, ''),
			       COALESCE(b.allowed_updates, '[]'::jsonb), b.last_update_id, b.is_active
			FROM bots b WHERE b.token_hash = $1
		`, tokenHash).Scan(&botID, &ownerID, &userID, &username, &displayName, &description, &shortDescription, &webhookURL, &allowedRaw, &lastUpdateID, &isActive)
		if err != nil || !isActive {
			fail("Unauthorized")
			return
		}
		c.Set("bot_id", botID)
		c.Set("bot_owner_id", ownerID)
		c.Set("bot_user_id", userID)
		c.Set("bot_username", username)
		c.Set("bot_display_name", displayName)
		c.Set("bot_description", description)
		c.Set("bot_short_description", shortDescription)
		c.Set("bot_webhook_url", webhookURL)
		c.Set("bot_allowed_updates", string(allowedRaw))
		c.Set("bot_last_update_id", lastUpdateID)
		c.Set("is_bot", true)
		if rdb != nil && limit > 0 {
			ctx := c.Request.Context()
			key := "botapi:rl:" + botID
			count, err := rdb.Incr(ctx, key).Result()
			if err == nil {
				if count == 1 {
					_ = rdb.Expire(ctx, key, time.Minute).Err()
				}
				if count > int64(limit) {
					retry := 60
					if ttl, terr := rdb.TTL(ctx, key).Result(); terr == nil && ttl > 0 {
						retry = int(ttl.Seconds())
						if retry < 1 {
							retry = 1
						}
					}
					c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{
						"ok":          false,
						"error_code":  http.StatusTooManyRequests,
						"description": "Too Many Requests: retry later",
						"parameters":  gin.H{"retry_after": retry},
					})
					return
				}
			}
		}
		c.Next()
	}
}
