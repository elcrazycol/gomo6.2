package middleware

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestBodyLimitMiddleware_RejectsOversizedJSON(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("MAX_JSON_BODY_BYTES", "1024")

	r := gin.New()
	r.Use(BodyLimitMiddleware())
	r.POST("/json", func(c *gin.Context) {
		_, err := io.ReadAll(c.Request.Body)
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "too large"})
			return
		}
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		c.Status(http.StatusOK)
	})

	body := bytes.NewReader(bytes.Repeat([]byte("a"), 4096))
	req := httptest.NewRequest(http.MethodPost, "/json", body)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized JSON, got %d: %s", w.Code, w.Body.String())
	}
}

func TestBodyLimitMiddleware_MultipartGetsUploadBudget(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("MAX_JSON_BODY_BYTES", "1024")
	t.Setenv("MAX_MULTIPART_BODY_BYTES", "10000")

	r := gin.New()
	r.Use(BodyLimitMiddleware())
	r.POST("/upload", func(c *gin.Context) {
		_, err := io.ReadAll(c.Request.Body)
		if err != nil {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": err.Error()})
			return
		}
		c.Status(http.StatusOK)
	})

	body := bytes.NewReader(bytes.Repeat([]byte("a"), 4096))
	req := httptest.NewRequest(http.MethodPost, "/upload", body)
	req.Header.Set("Content-Type", "multipart/form-data; boundary=x")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("multipart body within upload budget must pass, got %d: %s", w.Code, w.Body.String())
	}
}
