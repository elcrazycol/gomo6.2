package bots

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
)

const (
	testBotID  = "10000000-0000-0000-0000-000000000001"
	testConvID = "20000000-0000-0000-0000-000000000001"
	testUserID = "30000000-0000-0000-0000-000000000001"
)

func newTestService(t *testing.T) (*Service, sqlmock.Sqlmock) {
	t.Helper()
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unfulfilled sqlmock expectations: %v", err)
		}
		_ = db.Close()
	})
	return NewService(db, nil), mock
}

func TestEnqueueMessageEvent(t *testing.T) {
	svc, mock := newTestService(t)
	now := time.Now().UTC()

	mock.ExpectQuery(`SELECT b\.id, COALESCE\(b\.webhook_url`).
		WithArgs(testConvID, testUserID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "webhook_url", "webhook_secret", "allowed_updates"}).
			AddRow(testBotID, "", "", []byte("[]")))
	mock.ExpectQuery(`INSERT INTO bot_updates`).
		WithArgs(testBotID, "message", sqlmock.AnyArg(), int64(UpdateRetention.Seconds())).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(int64(42)))

	err := svc.EnqueueMessageEvent(context.Background(), MessageEvent{
		ConversationID: testConvID,
		SenderUserID:   testUserID,
		SenderUsername: "alice",
		UpdateType:     "message",
		MessageID:      "msg-1",
		Content:        "[b]hi[/b]",
		SentAt:         now,
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestEnqueueMessageEventNoBotIsNoop(t *testing.T) {
	svc, mock := newTestService(t)
	mock.ExpectQuery(`SELECT b\.id, COALESCE\(b\.webhook_url`).
		WithArgs(testConvID, testUserID).
		WillReturnError(sql.ErrNoRows)

	if err := svc.EnqueueMessageEvent(context.Background(), MessageEvent{
		ConversationID: testConvID, SenderUserID: testUserID, UpdateType: "message", MessageID: "m",
	}); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestGetUpdatesConfirmsOffsetAndReturnsUpdates(t *testing.T) {
	svc, mock := newTestService(t)
	payload := []byte(`{"message":{"message_id":"m1","text":"hello"}}`)
	mock.ExpectExec(`DELETE FROM bot_updates WHERE bot_id = \$1 AND id < \$2`).
		WithArgs(testBotID, int64(7)).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE bots SET last_update_id = GREATEST\(last_update_id, \$2\) WHERE id = \$1`).
		WithArgs(testBotID, int64(6)).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`DELETE FROM bot_updates WHERE bot_id = \$1 AND expires_at < NOW\(\)`).
		WithArgs(testBotID).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery(`SELECT u\.id, u\.payload`).
		WithArgs(testBotID, 10).
		WillReturnRows(sqlmock.NewRows([]string{"id", "payload"}).AddRow(int64(7), payload))

	updates, err := svc.GetUpdates(context.Background(), testBotID, 7, 10, 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(updates) != 1 || updates[0]["update_id"] != int64(7) {
		t.Fatalf("unexpected updates: %#v", updates)
	}
	msg, ok := updates[0]["message"].(map[string]any)
	if !ok || msg["message_id"] != "m1" {
		t.Fatalf("unexpected message payload: %#v", updates[0])
	}
}

func TestGetUpdatesLongPollReturnsWhenUpdateArrives(t *testing.T) {
	svc, mock := newTestService(t)
	svc.SetPollInterval(time.Millisecond)
	payload := []byte(`{"message":{"message_id":"m2","text":"later"}}`)

	mock.ExpectExec(`DELETE FROM bot_updates WHERE bot_id = \$1 AND expires_at < NOW\(\)`).
		WithArgs(testBotID).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery(`SELECT u\.id, u\.payload`).
		WithArgs(testBotID, 5).
		WillReturnRows(sqlmock.NewRows([]string{"id", "payload"}))
	mock.ExpectQuery(`SELECT u\.id, u\.payload`).
		WithArgs(testBotID, 5).
		WillReturnRows(sqlmock.NewRows([]string{"id", "payload"}).AddRow(int64(8), payload))

	updates, err := svc.GetUpdates(context.Background(), testBotID, 0, 5, 200*time.Millisecond)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(updates) != 1 || updates[0]["update_id"] != int64(8) {
		t.Fatalf("unexpected updates: %#v", updates)
	}
}

func TestSetWebhookValidatesURLBeforeSQL(t *testing.T) {
	svc, _ := newTestService(t)
	if _, err := svc.SetWebhook(context.Background(), testBotID, "http://example.com/hook", "", nil, false); err == nil {
		t.Fatal("expected https validation error")
	}
	if _, err := svc.SetWebhook(context.Background(), testBotID, "https://127.0.0.1/hook", "", nil, false); err == nil {
		t.Fatal("expected private host validation error")
	}
}

func TestGetWebhookInfo(t *testing.T) {
	svc, mock := newTestService(t)
	mock.ExpectQuery(`SELECT COALESCE\(b\.webhook_url, ''\)`).
		WithArgs(testBotID).
		WillReturnRows(sqlmock.NewRows([]string{
			"webhook_url", "allowed_updates", "webhook_last_error", "webhook_last_error_at", "webhook_last_delivery_at", "pending",
		}).AddRow("https://example.com/hook", []byte(`["message"]`), nil, nil, nil, 3))

	info, err := svc.GetWebhookInfo(context.Background(), testBotID)
	if err != nil {
		t.Fatal(err)
	}
	if info.URL != "https://example.com/hook" || info.PendingUpdateCount != 3 || len(info.AllowedUpdates) != 1 {
		t.Fatalf("unexpected info: %#v", info)
	}
}
