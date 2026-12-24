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

	mock.ExpectQuery(`SELECT b\.id, b\.user_id, b\.username, COALESCE\(b\.webhook_url`).
		WithArgs(testConvID, testUserID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "user_id", "username", "webhook_url", "webhook_secret", "allowed_updates"}).
			AddRow(testBotID, testUserID, "bot", "", "", []byte("[]")))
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
	mock.ExpectQuery(`SELECT b\.id, b\.user_id, b\.username, COALESCE\(b\.webhook_url`).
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

func TestSetMyCommandsValidationAndStore(t *testing.T) {
	svc, mock := newTestService(t)

	if err := svc.SetMyCommands(context.Background(), testBotID, []BotCommand{{Command: "Bad Command", Description: "x"}}); err == nil {
		t.Fatal("expected invalid command error")
	}
	if err := svc.SetMyCommands(context.Background(), testBotID, []BotCommand{{Command: "start", Description: ""}}); err == nil {
		t.Fatal("expected empty description error")
	}

	mock.ExpectExec(`UPDATE bots SET commands = \$2::jsonb WHERE id = \$1`).
		WithArgs(testBotID, `[{"command":"start","description":"Start","takes_args":false},{"command":"help","description":"Help","takes_args":true}]`).
		WillReturnResult(sqlmock.NewResult(0, 1))
	err := svc.SetMyCommands(context.Background(), testBotID, []BotCommand{
		{Command: "/START", Description: "Start"},
		{Command: "start", Description: "Duplicate is skipped"},
		{Command: "help", Description: " Help ", TakesArgs: true},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestGetAndDeleteMyCommands(t *testing.T) {
	svc, mock := newTestService(t)
	mock.ExpectQuery(`SELECT COALESCE\(commands, '\[\]'::jsonb\) FROM bots WHERE id = \$1`).
		WithArgs(testBotID).
		WillReturnRows(sqlmock.NewRows([]string{"commands"}).AddRow([]byte(`[{"command":"start","description":"Start","takes_args":false}]`)))
	cmds, err := svc.GetMyCommands(context.Background(), testBotID)
	if err != nil || len(cmds) != 1 || cmds[0].Command != "start" {
		t.Fatalf("cmds=%#v err=%v", cmds, err)
	}
	mock.ExpectExec(`UPDATE bots SET commands = '\[\]'::jsonb WHERE id = \$1`).
		WithArgs(testBotID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	if err := svc.DeleteMyCommands(context.Background(), testBotID); err != nil {
		t.Fatal(err)
	}
}

func TestBuildMessageObjectCommandEntity(t *testing.T) {
	msg := BuildMessageObject(MessageObjectInput{
		ID: "m1", ConversationID: "c1", SenderID: "u1", SenderUsername: "alice", Text: "/start@echo_bot hello",
	})
	entities, ok := msg["entities"].([]map[string]any)
	if !ok || len(entities) != 1 || entities[0]["type"] != "bot_command" || entities[0]["length"] != len("/start@echo_bot") {
		t.Fatalf("unexpected entities: %#v", msg["entities"])
	}
	plain := BuildMessageObject(MessageObjectInput{ID: "m2", ConversationID: "c1", SenderID: "u1", SenderUsername: "alice", Text: "hello /start"})
	if _, has := plain["entities"]; has {
		t.Fatalf("plain message must have no entities: %#v", plain)
	}
}

func TestValidateReplyMarkup(t *testing.T) {
	validInline := `{"inline_keyboard":[[{"text":"Ping","callback_data":"ping"},{"text":"Site","url":"https://example.com"}]]}`
	out, err := ValidateReplyMarkup([]byte(validInline))
	if err != nil {
		t.Fatalf("valid inline: %v", err)
	}
	if len(out) == 0 {
		t.Fatal("expected normalized markup")
	}
	if _, err := ValidateReplyMarkup([]byte(`{"inline_keyboard":[[{"text":"bad","callback_data":"x","url":"https://e.com"}]]}`)); err == nil {
		t.Fatal("expected both callback_data+url rejection")
	}
	if _, err := ValidateReplyMarkup([]byte(`{"inline_keyboard":[[{"text":"x","callback_data":"12345678901234567890123456789012345678901234567890123456789012345"}]]}`)); err == nil {
		t.Fatal("expected callback_data length rejection")
	}
	if _, err := ValidateReplyMarkup([]byte(`{"inline_keyboard":[[{"text":"x","url":"javascript:alert(1)"}]]}`)); err == nil {
		t.Fatal("expected unsafe url rejection")
	}
	if _, err := ValidateReplyMarkup([]byte(`{"reply_keyboard":[[{"text":"Да"},{"text":"Нет"}]],"resize_keyboard":true}`)); err != nil {
		t.Fatalf("valid reply keyboard: %v", err)
	}
	if out, err := ValidateReplyMarkup([]byte(`{"remove_keyboard":true}`)); err != nil || string(out) != `{"remove_keyboard":true}` {
		t.Fatalf("remove keyboard: %q %v", out, err)
	}
}

func TestBuildMessageObjectIncludesReplyMarkup(t *testing.T) {
	markup := []byte(`{"inline_keyboard":[[{"text":"Ping","callback_data":"ping"}]]}`)
	msg := BuildMessageObject(MessageObjectInput{
		ID: "m1", ConversationID: "c1", SenderID: "b1", SenderUsername: "bot", Text: "hi", IsBotSender: true, ReplyMarkup: markup,
	})
	if _, ok := msg["reply_markup"]; !ok {
		t.Fatalf("reply_markup missing: %#v", msg)
	}
}

func TestBuildMessageObjectNormalizedMedia(t *testing.T) {
	msg := BuildMessageObject(MessageObjectInput{
		ID: "m-media", ConversationID: "c1", SenderID: "u1", SenderUsername: "alice",
		Text: "caption", Type: "media", IsBotSender: true,
		Attachments: []map[string]any{{"file_id": "f1", "type": "image", "name": "a.png", "size": 10, "mime": "image/png", "width": 8, "height": 8}},
	})
	if msg["type"] != "photo" || msg["caption"] != "caption" {
		t.Fatalf("unexpected media message: %#v", msg)
	}
	photo, ok := msg["photo"].([]map[string]any)
	if !ok || len(photo) != 1 || photo[0]["file_id"] != "f1" {
		t.Fatalf("expected photo array: %#v", msg["photo"])
	}
}

func TestNormalizeMenuButton(t *testing.T) {
	out, err := normalizeMenuButton([]byte(`{"type":"commands","text":"Меню"}`))
	if err != nil || string(out) != `{"text":"Меню","type":"commands"}` {
		t.Fatalf("unexpected commands button: %s %v", out, err)
	}
	out, err = normalizeMenuButton(nil)
	if err != nil || string(out) != `{"type":"default"}` {
		t.Fatalf("unexpected default button: %s %v", out, err)
	}
	if _, err := normalizeMenuButton([]byte(`{"type":"web_app"}`)); err == nil {
		t.Fatal("expected unsupported menu button type to fail")
	}
}
