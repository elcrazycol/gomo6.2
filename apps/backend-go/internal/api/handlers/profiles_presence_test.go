package handlers

import (
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/websocket"
	"github.com/redis/go-redis/v9"
)

func TestApplyLivePresenceOverlaysRedisState(t *testing.T) {
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { rdb.Close() })

	hub := websocket.NewHub(rdb, nil)
	hub.TouchPresence("online-user")

	oldSeen := time.Now().UTC().Add(-time.Hour)
	profiles := []models.User{
		{ID: "online-user", IsOnline: false, LastSeen: &oldSeen},
		{ID: "unknown-user", IsOnline: true, LastSeen: &oldSeen},
	}
	handler := &ProfilesHandler{hub: hub}
	handler.applyLivePresence(profiles)

	if !profiles[0].IsOnline {
		t.Fatal("live online user must override the stale DB is_online=false")
	}
	if profiles[0].LastSeen == nil || time.Since(*profiles[0].LastSeen) > 5*time.Second {
		t.Fatalf("live last_seen must be refreshed, got %v", profiles[0].LastSeen)
	}
	// A row the presence store has never seen keeps the DB fallback.
	if !profiles[1].IsOnline || profiles[1].LastSeen == nil || !profiles[1].LastSeen.Equal(oldSeen) {
		t.Fatalf("unknown row must keep its DB fallback, got %+v", profiles[1])
	}
}
