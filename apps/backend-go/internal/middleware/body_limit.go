package middleware

import (
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

const (
	defaultJSONBodyLimit      int64 = 2 << 20  // 2 MiB — every JSON API payload
	defaultMultipartBodyLimit int64 = 64 << 20 // 64 MiB — uploads (50 MiB file cap + multipart overhead)
)

// BodyLimitMiddleware wraps request bodies with http.MaxBytesReader so a
// client cannot make a handler (or ShouldBindJSON / io.ReadAll) buffer an
// arbitrarily large payload into memory. JSON requests get a tight limit;
// multipart uploads get the upload-sized budget. Both are env-tunable.
func BodyLimitMiddleware() gin.HandlerFunc {
	jsonLimit := bodyLimitEnv("MAX_JSON_BODY_BYTES", defaultJSONBodyLimit)
	multipartLimit := bodyLimitEnv("MAX_MULTIPART_BODY_BYTES", defaultMultipartBodyLimit)

	return func(c *gin.Context) {
		if c.Request == nil || c.Request.Body == nil {
			c.Next()
			return
		}
		switch c.Request.Method {
		case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		default:
			c.Next()
			return
		}
		limit := jsonLimit
		if strings.HasPrefix(strings.ToLower(c.ContentType()), "multipart/form-data") {
			limit = multipartLimit
		}
		if limit > 0 {
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit)
		}
		c.Next()
	}
}

func bodyLimitEnv(key string, def int64) int64 {
	if raw := strings.TrimSpace(os.Getenv(key)); raw != "" {
		if n, err := strconv.ParseInt(raw, 10, 64); err == nil && n > 0 {
			return n
		}
	}
	return def
}
