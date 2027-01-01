package bots

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"strings"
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
	// Drops payment button: a valid UUID is accepted; a malformed id or a
	// second action is rejected.
	if _, err := ValidateReplyMarkup([]byte(`{"inline_keyboard":[[{"text":"Играть 50","drops_payment_id":"55555555-5555-5555-5555-555555555555"}]]}`)); err != nil {
		t.Fatalf("valid drops payment button: %v", err)
	}
	if _, err := ValidateReplyMarkup([]byte(`{"inline_keyboard":[[{"text":"bad","drops_payment_id":"not-a-uuid"}]]}`)); err == nil {
		t.Fatal("expected drops_payment_id UUID validation")
	}
	if _, err := ValidateReplyMarkup([]byte(`{"inline_keyboard":[[{"text":"bad","callback_data":"x","drops_payment_id":"55555555-5555-5555-5555-555555555555"}]]}`)); err == nil {
		t.Fatal("expected drops_payment_id+callback_data rejection")
	}
	if _, err := ValidateReplyMarkup([]byte(`{"inline_keyboard":[[{"text":"App","web_app":{"url":"https://app.example.com/mini"}}]]}`)); err != nil {
		t.Fatalf("valid inline web_app button: %v", err)
	}
	if _, err := ValidateReplyMarkup([]byte(`{"inline_keyboard":[[{"text":"App","web_app":{"url":"http://evil.example/app"}}]]}`)); err == nil {
		t.Fatal("expected insecure web_app url rejection")
	}
	if _, err := ValidateReplyMarkup([]byte(`{"reply_keyboard":[[{"text":"App","web_app":{"url":"https://app.example.com/mini"}}]]}`)); err != nil {
		t.Fatalf("valid reply web_app button: %v", err)
	}
	if _, err := ValidateReplyMarkup([]byte(`{"reply_keyboard":[[{"text":"Both","request_user":{},"web_app":{"url":"https://app.example.com/mini"}}]]}`)); err == nil {
		t.Fatal("expected reply button request_user+web_app rejection")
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
	out, err = normalizeMenuButton([]byte(`{"type":"web_app","text":"Открыть","web_app":{"url":"https://app.example.com/mini"}}`))
	if err != nil || !strings.Contains(string(out), `"type":"web_app"`) || !strings.Contains(string(out), `"url":"https://app.example.com/mini"`) {
		t.Fatalf("unexpected web_app menu button: %s %v", out, err)
	}
	if _, err := normalizeMenuButton([]byte(`{"type":"web_app"}`)); err == nil {
		t.Fatal("expected web_app menu button without text/url to fail")
	}
	if _, err := normalizeMenuButton([]byte(`{"type":"web_app","text":"Открыть","web_app":{"url":"javascript:1"}}`)); err == nil {
		t.Fatal("expected unsafe web_app menu url to fail")
	}
}

type captureSQLArg struct {
	value driver.Value
	ok    bool
}

func (c *captureSQLArg) Match(v driver.Value) bool {
	c.value = v
	c.ok = true
	return true
}

func TestBuildMessageObjectStickerCompact(t *testing.T) {
	payload := json.RawMessage(`{"sticker_id":"s-1","pack_id":"p-1","image_url":"u1/pack/cat emoji.webp","name":"cat","is_animated":true}`)
	msg := BuildMessageObject(MessageObjectInput{
		ID: "m1", ConversationID: "c1", SenderID: "u1", SenderUsername: "alice",
		Type: "sticker", Payload: payload,
	})
	if msg["type"] != "sticker" {
		t.Fatalf("type=%v", msg["type"])
	}
	if _, has := msg["text"]; has {
		t.Fatalf("sticker message must not carry an empty text field: %#v", msg)
	}
	if _, has := msg["caption"]; has {
		t.Fatalf("sticker message must not carry an empty caption: %#v", msg)
	}
	sticker, ok := msg["sticker"].(map[string]any)
	if !ok {
		t.Fatalf("missing sticker object: %#v", msg)
	}
	if sticker["id"] != "s-1" || sticker["pack_id"] != "p-1" || sticker["name"] != "cat" || sticker["animated"] != true {
		t.Fatalf("unexpected sticker: %#v", sticker)
	}
	if sticker["url"] != "/storage/v1/object/emojis/u1/pack/cat%20emoji.webp" {
		t.Fatalf("unexpected sticker url: %v", sticker["url"])
	}
}

func TestBuildMessageObjectStickerMissingPayload(t *testing.T) {
	msg := BuildMessageObject(MessageObjectInput{
		ID: "m1", ConversationID: "c1", SenderID: "u1", SenderUsername: "alice", Type: "sticker",
	})
	if msg["type"] != "sticker" {
		t.Fatalf("type=%v", msg["type"])
	}
	if _, has := msg["sticker"]; has {
		t.Fatalf("sticker payload missing but sticker object present: %#v", msg)
	}
	if _, has := msg["text"]; has {
		t.Fatalf("empty text should be omitted: %#v", msg)
	}
}

func TestBuildMessageObjectStickerPreservesRelativeAndAbsoluteURL(t *testing.T) {
	for _, rawURL := range []string{"/storage/v1/object/emojis/x.webp", "https://cdn.example/x.webp"} {
		msg := BuildMessageObject(MessageObjectInput{
			ID: "m1", ConversationID: "c1", SenderID: "u1", SenderUsername: "alice", Type: "sticker",
			Payload: json.RawMessage(`{"sticker_id":"s-1","pack_id":"p-1","image_url":"` + rawURL + `","name":"cat","is_animated":false}`),
		})
		sticker := msg["sticker"].(map[string]any)
		if sticker["url"] != rawURL {
			t.Fatalf("url %q became %v", rawURL, sticker["url"])
		}
	}
}

func TestBuildMessageObjectCustomEmojiEntity(t *testing.T) {
	msg := BuildMessageObject(MessageObjectInput{
		ID: "m1", ConversationID: "c1", SenderID: "u1", SenderUsername: "alice",
		Text: "hi [e:em-1] [b]bold[/b]",
	})
	if msg["text"] != "hi [e:em-1] bold" {
		t.Fatalf("text=%q", msg["text"])
	}
	entities, ok := msg["entities"].([]map[string]any)
	if !ok || len(entities) != 2 {
		t.Fatalf("unexpected entities: %#v", msg["entities"])
	}
	if entities[0]["type"] != "custom_emoji" || entities[0]["offset"] != 3 || entities[0]["length"] != 8 || entities[0]["id"] != "em-1" {
		t.Fatalf("unexpected custom emoji entity: %#v", entities[0])
	}
	if entities[1]["type"] != "bold" || entities[1]["offset"] != 12 || entities[1]["length"] != 4 {
		t.Fatalf("unexpected bold entity: %#v", entities[1])
	}
}

func TestBuildMessageObjectMediaWithoutCaptionOmitsText(t *testing.T) {
	msg := BuildMessageObject(MessageObjectInput{
		ID: "m1", ConversationID: "c1", SenderID: "u1", SenderUsername: "alice",
		Type:        "media",
		Attachments: []map[string]any{{"file_id": "f1", "type": "image", "name": "a.png", "size": 10, "mime": "image/png"}},
	})
	if _, has := msg["text"]; has {
		t.Fatalf("caption-less media should not carry empty text: %#v", msg)
	}
	if _, has := msg["caption"]; has {
		t.Fatalf("caption-less media should not carry empty caption: %#v", msg)
	}
}

func TestEnqueueMessageEventStickerPayloadReachesUpdate(t *testing.T) {
	svc, mock := newTestService(t)
	payload := json.RawMessage(`{"sticker_id":"s-1","pack_id":"p-1","image_url":"u1/p/cat.webp","name":"cat","is_animated":false}`)

	mock.ExpectQuery(`SELECT b\.id, b\.user_id, b\.username, COALESCE\(b\.webhook_url`).
		WithArgs(testConvID, testUserID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "user_id", "username", "webhook_url", "webhook_secret", "allowed_updates"}).
			AddRow(testBotID, "bot-user-1", "bot", "", "", []byte("[]")))
	captured := &captureSQLArg{}
	mock.ExpectQuery(`INSERT INTO bot_updates`).
		WithArgs(testBotID, "message", captured, int64(UpdateRetention.Seconds())).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(int64(43)))

	err := svc.EnqueueMessageEvent(context.Background(), MessageEvent{
		ConversationID: testConvID, SenderUserID: testUserID, SenderUsername: "alice",
		UpdateType: "message", MessageID: "m-sticker", MessageType: "sticker",
		Payload: payload, SentAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("enqueue: %v", err)
	}
	if !captured.ok {
		t.Fatal("insert payload was not matched")
	}
	raw, ok := captured.value.(string)
	if !ok {
		t.Fatalf("insert payload is not a string: %T", captured.value)
	}
	var body struct {
		Message map[string]any `json:"message"`
	}
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		t.Fatalf("unmarshal update: %v", err)
	}
	sticker, ok := body.Message["sticker"].(map[string]any)
	if !ok || sticker["id"] != "s-1" || sticker["pack_id"] != "p-1" || sticker["name"] != "cat" || sticker["animated"] != false {
		t.Fatalf("sticker object missing in update: %#v", body.Message)
	}
	if _, has := body.Message["text"]; has {
		t.Fatalf("sticker update leaked empty text: %#v", body.Message)
	}
}

func TestEnqueueMessageEventCustomEmojiEntityReachesUpdate(t *testing.T) {
	svc, mock := newTestService(t)
	mock.ExpectQuery(`SELECT b\.id, b\.user_id, b\.username, COALESCE\(b\.webhook_url`).
		WithArgs(testConvID, testUserID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "user_id", "username", "webhook_url", "webhook_secret", "allowed_updates"}).
			AddRow(testBotID, "bot-user-1", "bot", "", "", []byte("[]")))
	captured := &captureSQLArg{}
	mock.ExpectQuery(`INSERT INTO bot_updates`).
		WithArgs(testBotID, "message", captured, int64(UpdateRetention.Seconds())).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(int64(44)))

	err := svc.EnqueueMessageEvent(context.Background(), MessageEvent{
		ConversationID: testConvID, SenderUserID: testUserID, SenderUsername: "alice",
		UpdateType: "message", MessageID: "m-emoji", Content: "hi [e:em-1]", SentAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("enqueue: %v", err)
	}
	var body struct {
		Message map[string]any `json:"message"`
	}
	if err := json.Unmarshal([]byte(captured.value.(string)), &body); err != nil {
		t.Fatalf("unmarshal update: %v", err)
	}
	if body.Message["text"] != "hi [e:em-1]" {
		t.Fatalf("text=%v", body.Message["text"])
	}
	entities, _ := body.Message["entities"].([]any)
	if len(entities) != 1 {
		t.Fatalf("expected custom emoji entity, got %#v", body.Message["entities"])
	}
	ent := entities[0].(map[string]any)
	if ent["type"] != "custom_emoji" || ent["id"] != "em-1" {
		t.Fatalf("unexpected entity: %#v", ent)
	}
}

func TestLoadReplyMessageObjectStickerPreservesPayload(t *testing.T) {
	svc, mock := newTestService(t)
	payload := []byte(`{"sticker_id":"s-1","pack_id":"p-1","image_url":"u1/p/cat.webp","name":"cat","is_animated":true}`)
	now := time.Now().UTC()
	mock.ExpectQuery(`SELECT m\.content, m\.type, m\.payload, m\.sent_at`).
		WithArgs("m-reply", testConvID).
		WillReturnRows(sqlmock.NewRows([]string{
			"content", "type", "payload", "sent_at", "sender_user_id", "username", "display_name", "is_bot",
		}).AddRow("", "sticker", payload, now, "u-sender", "bob", "Bob", false))
	mock.ExpectQuery(`SELECT id::text, url, type, name, size, mime, meta\s+FROM message_attachments`).
		WithArgs("m-reply").
		WillReturnRows(sqlmock.NewRows([]string{"id", "url", "type", "name", "size", "mime", "meta"}))

	reply := svc.loadReplyMessageObject(context.Background(), testConvID, "m-reply")
	if reply == nil {
		t.Fatal("expected reply message object")
	}
	if reply["type"] != "sticker" {
		t.Fatalf("type=%v", reply["type"])
	}
	sticker, ok := reply["sticker"].(map[string]any)
	if !ok || sticker["id"] != "s-1" || sticker["animated"] != true {
		t.Fatalf("sticker payload lost in reply: %#v", reply)
	}
	if _, has := reply["text"]; has {
		t.Fatalf("sticker reply should not carry empty text: %#v", reply)
	}
}

func TestBuildMessageObjectRichPlainFallback(t *testing.T) {
	canonical := `{"v":1,"blocks":[{"type":"heading","level":2,"text":"Заголовок"},{"type":"paragraph","text":"Текст [b]жирный[/b] [e:em-1]"},{"type":"buttons","buttons":[{"text":"Ещё","callback_data":"more"}]}]}`
	msg := BuildMessageObject(MessageObjectInput{
		ID: "m-rich", ConversationID: "c1", SenderID: "u1", SenderUsername: "bot",
		Type: "rich", Text: canonical, IsBotSender: true,
	})
	if msg["type"] != "rich" {
		t.Fatalf("type=%v", msg["type"])
	}
	text, _ := msg["text"].(string)
	if !strings.Contains(text, "Заголовок") || !strings.Contains(text, "Текст жирный") || strings.Contains(text, "[b]") {
		t.Fatalf("unexpected rich fallback text: %q", text)
	}
	if _, has := msg["caption"]; has {
		t.Fatalf("rich fallback must not add caption: %#v", msg)
	}
}

func TestValidateReplyMarkupV2(t *testing.T) {
	cases := []string{
		`{"inline_keyboard":[[{"text":"Copy","copy_text":"hello"},{"text":"Disabled","disabled":true}]]}`,
		`{"inline_keyboard":[[{"text":"Primary","callback_data":"x","style":"primary"},{"text":"Deep","url":"/messages?user=u1"}]]}`,
		`{"force_reply":true,"input_field_placeholder":"Ответь боту…","selective":true}`,
		`{"reply_keyboard":[[{"text":"Выбрать","request_user":{"request_id":"pick-1"}}]],"one_time_keyboard":true,"input_field_placeholder":"Выбери…"}`,
	}
	for _, raw := range cases {
		if _, err := ValidateReplyMarkup([]byte(raw)); err != nil {
			t.Fatalf("expected valid %s: %v", raw, err)
		}
	}
	bad := []string{
		`{"inline_keyboard":[[{"text":"x","callback_data":"x","style":"neon"}]]}`,
		`{"inline_keyboard":[[{"text":"x","copy_text":"a","url":"https://e.com"}]]}`,
		`{"inline_keyboard":[[{"text":"x","url":"//evil.example"}]], "force_reply":true}`,
		`{"force_reply":false}`,
		`{"inline_keyboard":[[{"text":"x","copy_text":"` + strings.Repeat("a", 257) + `"}]]}`,
		`{"reply_keyboard":[[{"text":"x","request_user":{"request_id":"` + strings.Repeat("a", 65) + `"}}]]}`,
		`{"input_field_placeholder":"` + strings.Repeat("a", 129) + `","reply_keyboard":[[{"text":"x"}]]}`,
	}
	for _, raw := range bad {
		if _, err := ValidateReplyMarkup([]byte(raw)); err == nil {
			t.Fatalf("expected invalid markups to fail: %s", raw)
		}
	}
}

func TestBuildMessageObjectRichAndUsersShared(t *testing.T) {
	canonical := `{"v":1,"blocks":[{"type":"thinking","text":"думаю"},{"type":"paragraph","text":"Ответ"}]}`
	msg := BuildMessageObject(MessageObjectInput{
		ID: "m-rich", ConversationID: "c1", SenderID: "b1", SenderUsername: "bot",
		Type: "rich", Text: canonical, IsBotSender: true,
	})
	if msg["text"] != "думаю Ответ" {
		t.Fatalf("rich plain fallback: %#v", msg["text"])
	}
	rich, ok := msg["rich_message"].(json.RawMessage)
	if !ok || !strings.Contains(string(rich), `"thinking"`) {
		t.Fatalf("rich_message missing: %#v", msg["rich_message"])
	}
	shared := BuildMessageObject(MessageObjectInput{
		ID: "m-share", ConversationID: "c1", SenderID: "u1", SenderUsername: "alice", Text: "@bob",
		Payload: json.RawMessage(`{"request_user":{"request_id":"pick-1","user_id":"u2","username":"bob"}}`),
	})
	us, ok := shared["users_shared"].(map[string]any)
	if !ok || us["request_id"] != "pick-1" {
		t.Fatalf("users_shared: %#v", shared["users_shared"])
	}
	users := us["users"].([]map[string]any)
	if len(users) != 1 || users[0]["username"] != "bob" || users[0]["id"] != "u2" {
		t.Fatalf("users_shared users: %#v", users)
	}
}

func TestGetUpdatesWithAllowedFiltersByUpdateType(t *testing.T) {
	svc, mock := newTestService(t)
	payload := []byte(`{"message":{"message_id":"m1","text":"hello"}}`)

	mock.ExpectExec(`DELETE FROM bot_updates WHERE bot_id = \$1 AND expires_at < NOW\(\)`).
		WithArgs(testBotID).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery(`AND u\.update_type = ANY\(\$3\)`).
		WithArgs(testBotID, 10, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"id", "payload"}).AddRow(int64(9), payload))

	updates, err := svc.GetUpdatesWithAllowed(context.Background(), testBotID, 0, 10, 0, []string{"message", "callback_query"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(updates) != 1 || updates[0]["update_id"] != int64(9) {
		t.Fatalf("unexpected updates: %#v", updates)
	}
}

func TestValidateAllowedUpdatesRejectsUnknownType(t *testing.T) {
	if _, err := ValidateAllowedUpdates([]string{"message", "made_up_update"}); err == nil {
		t.Fatal("expected unsupported update type error")
	}
	got, err := ValidateAllowedUpdates([]string{"message", "message"})
	if err != nil || len(got) != 1 || got[0] != "message" {
		t.Fatalf("unexpected normalized list: %v %v", got, err)
	}
}

func TestEnqueueWebAppData(t *testing.T) {
	svc, mock := newTestService(t)
	now := time.Unix(1_800_000_000, 0).UTC()
	mock.ExpectQuery(`SELECT b\.id, b\.user_id, b\.username`).
		WithArgs(testConvID, testUserID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "user_id", "username", "webhook_url", "webhook_secret", "allowed_updates"}).
			AddRow(testBotID, "bot-user-1", "demo_bot", "", "", []byte("[]")))
	mock.ExpectQuery(`INSERT INTO bot_updates`).
		WithArgs(testBotID, "message", sqlmock.AnyArg(), int64(UpdateRetention.Seconds())).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(int64(55)))

	if err := svc.EnqueueWebAppData(context.Background(), testConvID, testUserID, "alice", "msg-webapp-1", `{"a":1}`, "Открыть", now); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestClaimWebAppURLsRejectsAnotherOwner(t *testing.T) {
	svc, mock := newTestService(t)
	mock.ExpectQuery(`SELECT owner_id::text, COALESCE\(web_app_allowed_domains, '\[\]'::jsonb\)`).
		WithArgs(testBotID).
		WillReturnRows(sqlmock.NewRows([]string{"owner_id", "web_app_allowed_domains"}).AddRow("owner-a", "[]"))
	mock.ExpectExec(`INSERT INTO bot_webapp_urls`).
		WithArgs("https://app.example.com/mini", testBotID, "owner-a").
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery(`SELECT owner_id::text FROM bot_webapp_urls WHERE url = \$1`).
		WithArgs("https://app.example.com/mini").
		WillReturnRows(sqlmock.NewRows([]string{"owner_id"}).AddRow("owner-b"))
	err := svc.ClaimWebAppURLs(context.Background(), testBotID, []string{"https://app.example.com/mini?pay=1"})
	if err == nil || !strings.Contains(err.Error(), "already used by another bot") {
		t.Fatalf("expected ownership conflict, got %v", err)
	}
}

func TestClaimWebAppURLsRejectsDomainOutsideAllowlist(t *testing.T) {
	svc, mock := newTestService(t)
	mock.ExpectQuery(`SELECT owner_id::text, COALESCE\(web_app_allowed_domains, '\[\]'::jsonb\)`).
		WithArgs(testBotID).
		WillReturnRows(sqlmock.NewRows([]string{"owner_id", "web_app_allowed_domains"}).AddRow("owner-a", `["app.example.com","*.example.org"]`))
	err := svc.ClaimWebAppURLs(context.Background(), testBotID, []string{"https://evil.example.net/mini"})
	if err == nil || !strings.Contains(err.Error(), "not allowed for this bot") {
		t.Fatalf("expected domain rejection, got %v", err)
	}
}

func TestClaimWebAppURLsAllowsWildcardDomain(t *testing.T) {
	svc, mock := newTestService(t)
	mock.ExpectQuery(`SELECT owner_id::text, COALESCE\(web_app_allowed_domains, '\[\]'::jsonb\)`).
		WithArgs(testBotID).
		WillReturnRows(sqlmock.NewRows([]string{"owner_id", "web_app_allowed_domains"}).AddRow("owner-a", `["*.example.org"]`))
	mock.ExpectExec(`INSERT INTO bot_webapp_urls`).
		WithArgs("https://sub.example.org/mini", testBotID, "owner-a").
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery(`SELECT owner_id::text FROM bot_webapp_urls WHERE url = \$1`).
		WithArgs("https://sub.example.org/mini").
		WillReturnRows(sqlmock.NewRows([]string{"owner_id"}).AddRow("owner-a"))
	if err := svc.ClaimWebAppURLs(context.Background(), testBotID, []string{"https://sub.example.org/mini?x=1"}); err != nil {
		t.Fatalf("wildcard domain must be allowed: %v", err)
	}
}
