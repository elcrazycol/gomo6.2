package middleware

import (
	"database/sql"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
)

// RejectInvalidAuth fails a request whose presented credential was rejected by
// OptionalAuth (credential expired/rotated, auth_invalid set) instead of
// letting a public/optional-auth handler answer 200 with guest-shaped data.
// The client treats the 401 as a cue to refresh the HttpOnly cookie and retry.
func RejectInvalidAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.GetBool("auth_invalid") {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "Token expired"})
			return
		}
		c.Next()
	}
}

func AuthMiddleware(authService *auth.AuthService) gin.HandlerFunc {
	return AuthMiddlewareWithDB(authService, nil)
}

// AuthenticateRequest validates the request credentials and stores claims in
// the Gin context without advancing the handler chain. It is useful for a
// handler that needs conditional authentication (for example, public storage
// buckets alongside the private uploads bucket).
func AuthenticateRequest(c *gin.Context, authService *auth.AuthService, db *sql.DB) bool {
	// If BotAuthMiddleware already set claims, skip JWT validation.
	if _, exists := c.Get("claims"); exists {
		return true
	}

	// Browser sessions use an HttpOnly access cookie; bots and API clients may
	// continue using Bearer tokens. Prefer an explicit Bearer token when present
	// so an old browser cookie cannot unexpectedly override an API call.
	rawToken := ""
	if authHeader := c.GetHeader("Authorization"); authHeader != "" {
		tokenParts := strings.Fields(authHeader)
		if len(tokenParts) != 2 || tokenParts[0] != "Bearer" {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "MIDDLEWARE: Invalid authorization header format"})
			c.Abort()
			return false
		}
		rawToken = tokenParts[1]
	} else {
		rawToken = CookieAuthToken(c)
	}
	if rawToken == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "MIDDLEWARE: Authorization required"})
		c.Abort()
		return false
	}
	if !ValidateCSRF(c) {
		return false
	}

	// Bot tokens are scoped to the Bot API only; they must never act as a
	// full user session on the general REST surface.
	if strings.HasPrefix(rawToken, "gomo6_bot_") {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Bot tokens are only valid for the Bot API"})
		c.Abort()
		return false
	}

	claims, err := authService.ValidateToken(rawToken)
	if err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "MIDDLEWARE: Invalid token"})
		c.Abort()
		return false
	}
	c.Set("claims", claims)
	return true
}

func AuthMiddlewareWithDB(authService *auth.AuthService, db *sql.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		if AuthenticateRequest(c, authService, db) {
			c.Next()
		}
	}
}

// OptionalAuthMiddleware parses the Authorization header if present and sets
// "claims" in context. Does NOT reject unauthenticated requests.
func OptionalAuthMiddleware(authService *auth.AuthService) gin.HandlerFunc {
	return OptionalAuthMiddlewareWithDB(authService, nil)
}

func OptionalAuthMiddlewareWithDB(authService *auth.AuthService, db *sql.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		// If already set claims, skip
		if _, exists := c.Get("claims"); exists {
			c.Next()
			return
		}

		rawToken := ""
		if authHeader := c.GetHeader("Authorization"); authHeader != "" {
			tokenParts := strings.Fields(authHeader)
			if len(tokenParts) != 2 || tokenParts[0] != "Bearer" {
				c.Set("auth_invalid", true)
				c.Next()
				return
			}
			rawToken = tokenParts[1]
		} else {
			rawToken = CookieAuthToken(c)
		}
		if rawToken == "" {
			c.Next()
			return
		}

		// Bot tokens are handled by the dedicated Bot API group only.
		if strings.HasPrefix(rawToken, "gomo6_bot_") {
			c.Next()
			return
		}

		claims, err := authService.ValidateToken(rawToken)
		if err != nil {
			// Credentials WERE presented but are expired/invalid (e.g. a token
			// rotated by a concurrent refresh). Handlers that personalize MUST
			// not silently downgrade to the anonymous view: they can answer 401
			// so the client refreshes and retries instead of showing a guest feed
			// to a logged-in user.
			c.Set("auth_invalid", true)
			c.Next()
			return
		}
		c.Set("claims", claims)
		c.Next()
	}
}
