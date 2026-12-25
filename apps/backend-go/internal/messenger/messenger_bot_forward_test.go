package messenger

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
)

func expectBotPrivateChat(mock sqlmock.Sqlmock, convID, botUserID string) {
	mock.ExpectQuery(`SELECT COALESCE\(c\.is_group, false\), COALESCE\(c\.is_notes, false\), COALESCE\(c\.is_service, false\),\s+EXISTS\(SELECT 1 FROM chat_members`).
		WithArgs(convID, botUserID).
		WillReturnRows(sqlmock.NewRows([]string{"is_group", "is_notes", "is_service", "is_member"}).
			AddRow(false, false, false, true))
}

func TestBotCopyMessage_StickerForwardPreservesStickerInfo(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	const botUserID = testUser3
	const stickerID = "30000000-0000-0000-0000-000000000001"
	const packID = "40000000-0000-0000-0000-000000000001"
	sourcePayload := []byte(`{"sticker_id":"` + stickerID + `","pack_id":"` + packID + `","image_url":"evil.example/x.webp","name":"cat","is_animated":false,"reply_markup":{"inline_keyboard":[]}}`)

	expectBotPrivateChat(mock, testConv2, botUserID)
	expectBotPrivateChat(mock, testConv1, botUserID)
	mock.ExpectQuery(`SELECT m\.content, m\.type, m\.payload, m\.sent_at,`).
		WithArgs(testMsg1, testConv1).
		WillReturnRows(sqlmock.NewRows([]string{
			"content", "type", "payload", "sent_at", "sender_user_id",
			"username", "display_name", "is_bot", "show_forward_username",
		}).AddRow("", "sticker", sourcePayload, time.Now().Add(-time.Minute), testUser1,
			"alice", "Alice", false, true))
	mock.ExpectQuery(`SELECT url, type, name, size, mime, meta\s+FROM message_attachments`).
		WithArgs(testMsg1).
		WillReturnRows(sqlmock.NewRows([]string{"url", "type", "name", "size", "mime", "meta"}))

	// SendMessage inside the bot copy: resolve canonical sticker from the DB,
	// enforce private 1:1 access, persist the forwarded sticker.
	mock.ExpectQuery(`FROM stickers s\s+JOIN sticker_packs p ON p.id = s.pack_id`).
		WithArgs(stickerID, botUserID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "pack_id", "name", "image_url", "is_animated"}).
			AddRow(stickerID, packID, "cat", "u1/p/cat.webp", true))
	mock.ExpectQuery(`FROM chat_conversations c`).
		WithArgs(testConv2, botUserID).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "is_member", "is_group", "is_notes", "is_service", "encryption_mode", "other_user", "peer_blocked_me",
		}).AddRow(testConv2, true, false, false, false, "server", "", false))
	mock.ExpectBegin()
	mock.ExpectQuery(`INSERT INTO chat_messages`).
		WithArgs(testConv2, botUserID, sqlmock.AnyArg(), sqlmock.AnyArg(), nil, "sticker", sqlmock.AnyArg(), 0, nil).
		WillReturnRows(sqlmock.NewRows(insertMessageRowColumns).AddRow(
			int64(40), "20000000-0000-0000-0000-000000000040", testConv2, botUserID, nil,
			"", "sticker", nil, 0, nil, false, false, nil, time.Now(), "c",
		))
	mock.ExpectExec(`UPDATE chat_conversations\s+SET last_message_preview = \$1, last_message_sender_id = \$2, updated_at = NOW\(\)\s+WHERE id = \$3`).
		WithArgs(sqlmock.AnyArg(), botUserID, testConv2).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	msg, err := handler.BotCopyMessage(context.Background(), botUserID, "bot", testConv2, testConv1, testMsg1, true, nil)
	if err != nil {
		t.Fatalf("BotCopyMessage: %v", err)
	}
	if msg.Type != "sticker" {
		t.Fatalf("type=%q", msg.Type)
	}
	if msg.Content != "" {
		t.Fatalf("content=%q", msg.Content)
	}
	var payload map[string]any
	if err := json.Unmarshal(msg.Payload, &payload); err != nil {
		t.Fatalf("payload: %v (%s)", err, msg.Payload)
	}
	if payload["sticker_id"] != stickerID || payload["image_url"] != "u1/p/cat.webp" || payload["is_animated"] != true {
		t.Fatalf("canonical sticker info missing: %#v", payload)
	}
	if _, has := payload["reply_markup"]; has {
		t.Fatalf("source reply_markup must not be copied: %#v", payload)
	}
	if payload["forward_from_message_id"] != testMsg1 || payload["forward_from_chat_id"] != testConv1 {
		t.Fatalf("forward metadata missing: %#v", payload)
	}
}

func TestBotSendSticker_SendsCanonicalSticker(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	const botUserID = testUser3
	const stickerID = "30000000-0000-0000-0000-000000000001"
	const packID = "40000000-0000-0000-0000-000000000001"

	expectBotPrivateChat(mock, testConv2, botUserID)
	mock.ExpectQuery(`FROM stickers s\s+JOIN sticker_packs p ON p.id = s.pack_id`).
		WithArgs(stickerID, botUserID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "pack_id", "name", "image_url", "is_animated"}).
			AddRow(stickerID, packID, "cat", "u1/p/cat.webp", true))
	mock.ExpectQuery(`FROM chat_conversations c`).
		WithArgs(testConv2, botUserID).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "is_member", "is_group", "is_notes", "is_service", "encryption_mode", "other_user", "peer_blocked_me",
		}).AddRow(testConv2, true, false, false, false, "server", "", false))
	mock.ExpectBegin()
	mock.ExpectQuery(`INSERT INTO chat_messages`).
		WithArgs(testConv2, botUserID, sqlmock.AnyArg(), "c-sticker", nil, "sticker", sqlmock.AnyArg(), 0, nil).
		WillReturnRows(sqlmock.NewRows(insertMessageRowColumns).AddRow(
			int64(50), "20000000-0000-0000-0000-000000000050", testConv2, botUserID, nil,
			"", "sticker", nil, 0, nil, false, false, nil, time.Now(), "c-sticker",
		))
	mock.ExpectExec(`UPDATE chat_conversations\s+SET last_message_preview = \$1, last_message_sender_id = \$2, updated_at = NOW\(\)\s+WHERE id = \$3`).
		WithArgs(sqlmock.AnyArg(), botUserID, testConv2).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	markup := json.RawMessage(`{"inline_keyboard":[[{"text":"Go","callback_data":"go"}]]}`)
	msg, err := handler.BotSendSticker(context.Background(), botUserID, "bot", testConv2, stickerID, nil, "c-sticker", markup)
	if err != nil {
		t.Fatalf("BotSendSticker: %v", err)
	}
	if msg.Type != "sticker" || msg.Content != "" {
		t.Fatalf("unexpected message: %#v", msg)
	}
	var payload map[string]any
	if err := json.Unmarshal(msg.Payload, &payload); err != nil {
		t.Fatalf("payload: %v", err)
	}
	if payload["sticker_id"] != stickerID || payload["image_url"] != "u1/p/cat.webp" || payload["is_animated"] != true {
		t.Fatalf("unexpected canonical sticker payload: %#v", payload)
	}
	if _, has := payload["reply_markup"]; !has {
		t.Fatalf("reply_markup was lost: %#v", payload)
	}
}

func TestBotSendSticker_Validation(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	const botUserID = testUser3
	expectBotPrivateChat(mock, testConv2, botUserID)
	if _, err := handler.BotSendSticker(context.Background(), botUserID, "bot", testConv2, "not-a-uuid", nil, "", nil); err == nil {
		t.Fatal("expected invalid sticker id error")
	}
}

func TestBotSendMediaGroup_Validation(t *testing.T) {
	handler, _ := setupMessengerHandler(t)
	if _, err := handler.BotSendMediaGroup(context.Background(), testUser3, "bot", "not-a-uuid", nil, nil, "", nil); err == nil {
		t.Fatal("expected invalid chat id error")
	}
}
