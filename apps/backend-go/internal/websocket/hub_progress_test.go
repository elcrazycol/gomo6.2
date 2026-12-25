package websocket

import "testing"

// PublishProgressUpdated is a nil-safe personal hint: no Redis (or a nil hub)
// is a silent no-op, and an empty user id is ignored.
func TestPublishProgressUpdated_NilSafe(t *testing.T) {
	hub := NewHub(nil, nil)
	if err := hub.PublishProgressUpdated("user-1"); err != nil {
		t.Fatalf("nil-redis publish must be a silent no-op, got: %v", err)
	}
	if err := hub.PublishProgressUpdated(""); err != nil {
		t.Fatalf("empty user id must be a silent no-op, got: %v", err)
	}
	var nilHub *Hub
	if err := nilHub.PublishProgressUpdated("user-1"); err != nil {
		t.Fatalf("nil hub publish must be a silent no-op, got: %v", err)
	}
}

// The progress hint is private: it goes only to notifications_<userID>, never
// to another user's room.
func TestHandleRedisEvent_ProgressUpdatedRoutesToOwnNotificationsRoom(t *testing.T) {
	hub := NewHub(nil, nil)
	client := newTestClient(hub, "user-1", "Alice")
	hub.SubscribeToRoom(client, "notifications_user-1")
	other := newTestClient(hub, "user-2", "Bob")
	hub.SubscribeToRoom(other, "notifications_user-2")

	hub.handleRedisEvent(RealtimeEvent{
		Type:    MessageTypeProgressUpdated,
		Payload: map[string]interface{}{"user_id": "user-1"},
	})
	waitForBuffer()

	select {
	case msg := <-client.Send:
		if !containsStr(string(msg), `"progress_updated"`) {
			t.Errorf("expected progress_updated in %s", string(msg))
		}
		if !containsStr(string(msg), `"user_id":"user-1"`) {
			t.Errorf("expected user_id in %s", string(msg))
		}
	default:
		t.Error("progress_updated must reach the user's own notifications room")
	}

	select {
	case msg := <-other.Send:
		t.Errorf("progress_updated leaked to another user: %s", string(msg))
	default:
	}
}
