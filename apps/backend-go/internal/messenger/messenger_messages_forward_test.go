package messenger

import (
	"net/http"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

func TestForwardMessages_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := ForwardMessagesRequest{
		SourceConversationID: testConv1,
		MessageIDs:           []string{testMsg1},
		ClientIDs:            []string{"fwd-1"},
	}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/"+testConv2+"/messages/forward", body, claims, map[string]string{"id": testConv2})

	expectConversationAccess(mock, testConv1, testUser1, "", true, false, false, "server")
	expectConversationAccess(mock, testConv2, testUser1, "", true, false, false, "server")

	sentAt := time.Now().Add(-time.Minute)
	mock.ExpectQuery(`SELECT m\.id, m\.content, m\.type, m\.payload, m\.sent_at,`).
		WithArgs(testConv1, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "content", "type", "payload", "sent_at",
			"sender_user_id", "username", "display_name", "is_bot", "show_forward_username",
		}).AddRow(testMsg1, "Hello, world!", "text", nil, sentAt, testUser2, "bob", "Bob", false, true))

	mock.ExpectQuery(`SELECT message_id, url, type, name, size, mime, meta\s+FROM message_attachments`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"message_id"})) // no attachments — scan never runs

	mock.ExpectBegin()
	mock.ExpectQuery(`INSERT INTO chat_messages`).
		WithArgs(testConv2, testUser1, sqlmock.AnyArg(), "fwd-1", nil, "text", sqlmock.AnyArg(), 0, nil).
		WillReturnRows(sqlmock.NewRows(insertMessageRowColumns).AddRow(
			int64(11), "20000000-0000-0000-0000-000000000011", testConv2, testUser1, nil,
			"", "text", nil, 0, nil, false, false, nil, time.Now(), "fwd-1",
		))
	mock.ExpectExec(`UPDATE chat_conversations\s+SET last_message_preview = \$1, last_message_sender_id = \$2, updated_at = NOW\(\)\s+WHERE id = \$3`).
		WithArgs(sqlmock.AnyArg(), testUser1, testConv2).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	handler.ForwardMessages(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d. Body: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(data) != 1 {
		t.Fatalf("expected 1 forwarded message, got %d", len(data))
	}
	msg := data[0].(map[string]interface{})
	if msg["content"] != "Hello, world!" {
		t.Fatalf("expected forwarded plaintext, got %v", msg["content"])
	}
	payload, ok := msg["payload"].(map[string]interface{})
	if !ok {
		t.Fatalf("expected forward payload, got %#v", msg["payload"])
	}
	if _, ok := payload["forward_from"]; !ok {
		t.Fatalf("expected forward_from metadata, got %#v", payload)
	}
}

func TestForwardMessages_CopiesAttachmentsAndSetsMediaType(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := ForwardMessagesRequest{
		SourceConversationID: testConv1,
		MessageIDs:           []string{testMsg2},
		ClientIDs:            []string{"fwd-photo"},
	}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/"+testConv2+"/messages/forward", body, claims, map[string]string{"id": testConv2})

	expectConversationAccess(mock, testConv1, testUser1, "", true, false, false, "server")
	expectConversationAccess(mock, testConv2, testUser1, "", true, false, false, "server")

	mock.ExpectQuery(`SELECT m\.id, m\.content, m\.type, m\.payload, m\.sent_at,`).
		WithArgs(testConv1, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "content", "type", "payload", "sent_at",
			"sender_user_id", "username", "display_name", "is_bot", "show_forward_username",
		}).AddRow(testMsg2, "", "media", nil, time.Now().Add(-time.Minute), testUser2, "bob", "Bob", false, true))
	mock.ExpectQuery(`SELECT message_id, url, type, name, size, mime, meta\s+FROM message_attachments`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"message_id", "url", "type", "name", "size", "mime", "meta"}).
			AddRow(testMsg2, testUser2+"/messenger/photo.jpg", "image", "photo.jpg", 1234, "image/jpeg", `{"width":100,"height":100}`))

	mock.ExpectBegin()
	mock.ExpectQuery(`INSERT INTO chat_messages`).
		WithArgs(testConv2, testUser1, sqlmock.AnyArg(), "fwd-photo", nil, "media", sqlmock.AnyArg(), 0, nil).
		WillReturnRows(sqlmock.NewRows(insertMessageRowColumns).AddRow(
			int64(12), "20000000-0000-0000-0000-000000000012", testConv2, testUser1, nil,
			"", "media", nil, 0, nil, false, false, nil, time.Now(), "fwd-photo",
		))
	mock.ExpectQuery(`INSERT INTO message_attachments`).
		WithArgs("20000000-0000-0000-0000-000000000012", testUser2+"/messenger/photo.jpg", "image", "photo.jpg", int64(1234), "image/jpeg", sqlmock.AnyArg(), 0).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow("30000000-0000-0000-0000-000000000001"))
	mock.ExpectExec(`UPDATE chat_conversations\s+SET last_message_preview = \$1, last_message_sender_id = \$2, updated_at = NOW\(\)\s+WHERE id = \$3`).
		WithArgs(sqlmock.AnyArg(), testUser1, testConv2).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	handler.ForwardMessages(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	msg := data[0].(map[string]interface{})
	if msg["type"] != "media" {
		t.Fatalf("expected media type, got %v", msg["type"])
	}
	atts, ok := msg["attachments"].([]interface{})
	if !ok || len(atts) != 1 {
		t.Fatalf("expected 1 copied attachment, got %#v", msg["attachments"])
	}
}

func TestForwardMessages_HidesSenderWhenPrivacyDisabled(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := ForwardMessagesRequest{
		SourceConversationID: testConv1,
		MessageIDs:           []string{testMsg1},
		ClientIDs:            []string{"fwd-hidden"},
	}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/"+testConv2+"/messages/forward", body, claims, map[string]string{"id": testConv2})

	expectConversationAccess(mock, testConv1, testUser1, "", true, false, false, "server")
	expectConversationAccess(mock, testConv2, testUser1, "", true, false, false, "server")
	mock.ExpectQuery(`SELECT m\.id, m\.content, m\.type, m\.payload, m\.sent_at,`).
		WithArgs(testConv1, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "content", "type", "payload", "sent_at",
			"sender_user_id", "username", "display_name", "is_bot", "show_forward_username",
		}).AddRow(testMsg1, "Secret text", "text", nil, time.Now(), testUser2, "bob", "Bob", false, false))
	mock.ExpectQuery(`SELECT message_id, url, type, name, size, mime, meta\s+FROM message_attachments`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"message_id", "url", "type", "name", "size", "mime", "meta"}))

	mock.ExpectBegin()
	mock.ExpectQuery(`INSERT INTO chat_messages`).
		WithArgs(testConv2, testUser1, sqlmock.AnyArg(), "fwd-hidden", nil, "text", sqlmock.AnyArg(), 0, nil).
		WillReturnRows(sqlmock.NewRows(insertMessageRowColumns).AddRow(
			int64(13), "20000000-0000-0000-0000-000000000013", testConv2, testUser1, nil,
			"", "text", nil, 0, nil, false, false, nil, time.Now(), "fwd-hidden",
		))
	mock.ExpectExec(`UPDATE chat_conversations\s+SET last_message_preview`).
		WithArgs(sqlmock.AnyArg(), testUser1, testConv2).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	handler.ForwardMessages(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	payload := data[0].(map[string]interface{})["payload"].(map[string]interface{})
	if _, has := payload["forward_from"]; has {
		t.Fatalf("hidden sender must not carry forward_from: %#v", payload)
	}
	if payload["forward_sender_hidden"] != true {
		t.Fatalf("expected forward_sender_hidden=true, got %#v", payload)
	}
}

func TestForwardMessages_BlockedSourceRejected(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := ForwardMessagesRequest{
		SourceConversationID: testConv1,
		MessageIDs:           []string{testMsg1},
		ClientIDs:            []string{"fwd-blocked"},
	}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/"+testConv2+"/messages/forward", body, claims, map[string]string{"id": testConv2})

	// Source is a 1:1 chat whose peer blocked the caller: forwarding must stop
	// before reading source messages or touching the target chat.
	expectConversationAccessPeerBlocked(mock, testConv1, testUser1, testUser2)

	handler.ForwardMessages(c)

	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for blocked source, got %d: %s", w.Code, w.Body.String())
	}
}

func TestForwardMessages_SourceNotMember(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := ForwardMessagesRequest{SourceConversationID: testConv1, MessageIDs: []string{testMsg1}}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/"+testConv2+"/messages/forward", body, claims, map[string]string{"id": testConv2})

	expectNoConversationAccess(mock, testConv1, testUser1)
	handler.ForwardMessages(c)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d: %s", w.Code, w.Body.String())
	}
}

func TestForwardMessages_EncryptedSourceRejected(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := ForwardMessagesRequest{SourceConversationID: testConv1, MessageIDs: []string{testMsg1}}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/"+testConv2+"/messages/forward", body, claims, map[string]string{"id": testConv2})

	expectConversationAccess(mock, testConv1, testUser1, "", false, true, false, "server")
	handler.ForwardMessages(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for encrypted source, got %d: %s", w.Code, w.Body.String())
	}
}

func TestForwardMessages_MissingMessage(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := ForwardMessagesRequest{SourceConversationID: testConv1, MessageIDs: []string{testMsg1}}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/"+testConv2+"/messages/forward", body, claims, map[string]string{"id": testConv2})

	expectConversationAccess(mock, testConv1, testUser1, "", true, false, false, "server")
	expectConversationAccess(mock, testConv2, testUser1, "", true, false, false, "server")
	mock.ExpectQuery(`SELECT m\.id, m\.content, m\.type, m\.payload, m\.sent_at,`).
		WithArgs(testConv1, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "content", "type", "payload", "sent_at",
			"sender_user_id", "username", "display_name", "is_bot", "show_forward_username",
		}))
	mock.ExpectQuery(`SELECT message_id, url, type, name, size, mime, meta\s+FROM message_attachments`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"message_id"}))

	handler.ForwardMessages(c)
	if w.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing message, got %d: %s", w.Code, w.Body.String())
	}
}

func TestForwardMessages_PreservesStickerPayloadAndType(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	body := ForwardMessagesRequest{
		SourceConversationID: testConv1,
		MessageIDs:           []string{testMsg1},
		ClientIDs:            []string{"fwd-sticker"},
	}
	c, w := testutil.NewPOSTContext("/api/v1/messenger/conversations/"+testConv2+"/messages/forward", body, claims, map[string]string{"id": testConv2})

	const stickerID = "30000000-0000-0000-0000-000000000001"
	const packID = "40000000-0000-0000-0000-000000000001"
	stickerPayload := []byte(`{"sticker_id":"` + stickerID + `","pack_id":"` + packID + `","image_url":"u1/p/cat.webp","name":"cat","is_animated":false}`)

	expectConversationAccess(mock, testConv1, testUser1, "", true, false, false, "server")
	expectConversationAccess(mock, testConv2, testUser1, "", true, false, false, "server")

	sentAt := time.Now().Add(-time.Minute)
	mock.ExpectQuery(`SELECT m\.id, m\.content, m\.type, m\.payload, m\.sent_at,`).
		WithArgs(testConv1, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "content", "type", "payload", "sent_at",
			"sender_user_id", "username", "display_name", "is_bot", "show_forward_username",
		}).AddRow(testMsg1, "", "sticker", stickerPayload, sentAt, testUser2, "bob", "Bob", false, true))

	mock.ExpectQuery(`SELECT message_id, url, type, name, size, mime, meta\s+FROM message_attachments`).
		WithArgs(sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"message_id"}))

	mock.ExpectBegin()
	mock.ExpectQuery(`INSERT INTO chat_messages`).
		WithArgs(testConv2, testUser1, sqlmock.AnyArg(), "fwd-sticker", nil, "sticker", sqlmock.AnyArg(), 0, nil).
		WillReturnRows(sqlmock.NewRows(insertMessageRowColumns).AddRow(
			int64(31), "20000000-0000-0000-0000-000000000031", testConv2, testUser1, nil,
			"", "sticker", nil, 0, nil, false, false, nil, time.Now(), "fwd-sticker",
		))
	mock.ExpectExec(`UPDATE chat_conversations\s+SET last_message_preview = \$1, last_message_sender_id = \$2, updated_at = NOW\(\)\s+WHERE id = \$3`).
		WithArgs(sqlmock.AnyArg(), testUser1, testConv2).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	handler.ForwardMessages(c)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSONArray(w.Body.Bytes())
	if err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	msg := data[0].(map[string]interface{})
	if msg["type"] != "sticker" || msg["content"] != "" {
		t.Fatalf("expected sticker envelope, got %#v", msg)
	}
	payload, ok := msg["payload"].(map[string]interface{})
	if !ok {
		t.Fatalf("missing payload: %#v", msg["payload"])
	}
	if payload["sticker_id"] != stickerID || payload["image_url"] != "u1/p/cat.webp" {
		t.Fatalf("sticker payload lost in forward: %#v", payload)
	}
	if _, ok := payload["forward_from"]; !ok {
		t.Fatalf("forward metadata missing: %#v", payload)
	}
}
