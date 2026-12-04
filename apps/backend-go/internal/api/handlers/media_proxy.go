package handlers

import (
	"context"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/linkpreview"
	"github.com/gomo6/backend/internal/models"
)

// MediaProxyHandler serves third-party images through our own origin.
//
// The app renders user-supplied images (avatars, post attachments, link-card
// covers). If the browser loaded those URLs directly, the remote server would
// learn every viewer's IP, User-Agent and the moment they saw the post — a
// trivial way to deanonymise readers. The proxy fetches the image server-side
// (with the same SSRF-hardened dialer as link previews) and returns it
// same-origin, so the remote server only ever sees this server.
type MediaProxyHandler struct {
	fetcher *linkpreview.Fetcher
}

func NewMediaProxyHandler(fetcher *linkpreview.Fetcher) *MediaProxyHandler {
	return &MediaProxyHandler{fetcher: fetcher}
}

// Proxy handles GET /api/v1/media/proxy?url=…
func (h *MediaProxyHandler) Proxy(c *gin.Context) {
	raw := strings.TrimSpace(c.Query("url"))
	if raw == "" {
		c.JSON(400, models.ErrorResponse("url is required"))
		return
	}

	// Refuse to proxy our own host: that would create a request loop through
	// the public origin (the safe dialer would happily reach the VPS IP).
	if parsed, err := url.Parse(raw); err == nil {
		ownHost := c.Request.Host
		if h, _, splitErr := net.SplitHostPort(ownHost); splitErr == nil {
			ownHost = h
		}
		if strings.EqualFold(parsed.Hostname(), ownHost) {
			c.JSON(400, models.ErrorResponse("url is not allowed"))
			return
		}
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()

	data, contentType, err := h.fetcher.FetchImage(ctx, raw)
	if err != nil {
		c.JSON(404, models.ErrorResponse("image unavailable"))
		return
	}

	c.Header("Content-Type", contentType)
	c.Header("Cache-Control", "public, max-age=86400, immutable")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Security-Policy", "sandbox")
	c.Data(200, contentType, data)
}
