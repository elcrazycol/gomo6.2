package middleware

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
)

func TestBotAuthMiddleware(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	raw := "gomo6_bot_testtoken"
	sum := sha256.Sum256([]byte(raw))
	hash := hex.EncodeToString(sum[:])

	mock.ExpectQuery(`SELECT b\.id, b\.owner_id`).
		WithArgs(hash).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "owner_id", "user_id", "username", "display_name", "description", "short_description",
			"webhook_url", "allowed_updates", "last_update_id", "is_active",
		}).AddRow("bot-1", "owner-1", "user-1", "echo_bot", "Echo", "desc", "short", "", []byte("[]"), int64(0), true))

	var gotBot, gotUser string
	router := gin.New()
	router.Use(BotAuthMiddleware(db))
	router.POST("/api/v1/bot/:method", func(c *gin.Context) {
		gotBot = c.GetString("bot_id")
		gotUser = c.GetString("bot_user_id")
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	req := httptest.NewRequest(http.MethodPost, "/api/v1/bot/getMe", nil)
	req.Header.Set("Authorization", "Bearer "+raw)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Code != http.StatusOK || gotBot != "bot-1" || gotUser != "user-1" {
		t.Fatalf("status=%d bot=%q user=%q body=%s", w.Code, gotBot, gotUser, w.Body.String())
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

func TestBotAuthMiddlewareRejectsNonBotToken(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, _, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	router := gin.New()
	router.Use(BotAuthMiddleware(db))
	router.POST("/api/v1/bot/:method", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"ok": true}) })
	req := httptest.NewRequest(http.MethodPost, "/api/v1/bot/getMe", nil)
	req.Header.Set("Authorization", "Bearer regular-jwt")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}
