package botapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/bots"
	"github.com/gomo6/backend/internal/messenger"
)

type fakeBridge struct {
	sentContent     string
	mediaKind       string
	mediaName       string
	mediaBytes      int
	sentChat        string
	sentReplyTo     *string
	sentClient      string
	sendErr         error
	message         *messenger.MessageResponse
	chat            *messenger.BotChatInfo
	editedContent   string
	editedMarkup    json.RawMessage
	editedMarkupSet bool
	editedRich      string
	uploadedRichURL string
	draft           *messenger.BotDraftInput
	mediaExisting   string
	stickerID       string
	richContent     string
	mediaGroupItems []messenger.BotMediaGroupItem
	file            *messenger.BotExistingAttachment
	copyTarget      string
	copySource      string
	copyMessageID   string
	copyAsForward   bool
	deletedMessages []string
}

func (f *fakeBridge) BotSendMessage(_ context.Context, _, _, conversationID, content string, replyTo *string, clientID string, _ json.RawMessage) (*messenger.MessageResponse, error) {
	f.sentChat = conversationID
	f.sentContent = content
	f.sentReplyTo = replyTo
	f.sentClient = clientID
	if f.sendErr != nil {
		return nil, f.sendErr
	}
	if f.message != nil {
		return f.message, nil
	}
	return &messenger.MessageResponse{ID: "m1", ConversationID: conversationID, Content: content, SentAt: "2026-01-01T00:00:00Z"}, nil
}
func (f *fakeBridge) BotSendSticker(_ context.Context, _, _, conversationID, stickerID string, _ *string, _ string, _ json.RawMessage) (*messenger.MessageResponse, error) {
	f.stickerID = stickerID
	if f.sendErr != nil {
		return nil, f.sendErr
	}
	if f.message != nil {
		return f.message, nil
	}
	return &messenger.MessageResponse{
		ID: "m-sticker", ConversationID: conversationID, Type: "sticker", Content: "",
		Payload: json.RawMessage(`{"sticker_id":"` + stickerID + `","pack_id":"p-1","image_url":"u1/p/cat.webp","name":"cat","is_animated":false}`),
		SentAt:  "2026-01-01T00:00:00Z",
	}, nil
}

func (f *fakeBridge) BotSendRichMessage(_ context.Context, _, _, conversationID, content string, _ *string, _ string, _ json.RawMessage) (*messenger.MessageResponse, error) {
	f.richContent = content
	if f.sendErr != nil {
		return nil, f.sendErr
	}
	if f.message != nil {
		return f.message, nil
	}
	return &messenger.MessageResponse{ID: "m-rich", ConversationID: conversationID, Type: "rich", Content: content, SentAt: "2026-01-01T00:00:00Z"}, nil
}

func (f *fakeBridge) BotSendMediaGroup(_ context.Context, _, _, conversationID string, items []messenger.BotMediaGroupItem, _ *string, _ string, _ json.RawMessage) (*messenger.MessageResponse, error) {
	f.mediaGroupItems = items
	if f.sendErr != nil {
		return nil, f.sendErr
	}
	if f.message != nil {
		return f.message, nil
	}
	atts := make([]messenger.Attachment, 0, len(items))
	for i, item := range items {
		atts = append(atts, messenger.Attachment{
			ID: fmt.Sprintf("a%d", i+1), Type: "image", Name: item.Media.Filename,
			Size: int64(len(item.Media.Data)), Mime: item.Media.Mime,
		})
	}
	caption := ""
	for _, item := range items {
		if item.Caption != "" {
			if caption != "" {
				caption += "\n\n"
			}
			caption += item.Caption
		}
	}
	return &messenger.MessageResponse{ID: "m-group", ConversationID: conversationID, Type: "media", Content: caption, Attachments: atts, SentAt: "2026-01-01T00:00:00Z"}, nil
}

func (f *fakeBridge) BotSendMedia(_ context.Context, _, _, conversationID string, mediaInput messenger.BotMediaInput, caption string, _ *string, _ string, _ json.RawMessage) (*messenger.MessageResponse, error) {
	f.mediaKind = mediaInput.Kind
	f.mediaName = mediaInput.Filename
	f.mediaBytes = len(mediaInput.Data)
	if mediaInput.Existing != nil {
		f.mediaExisting = mediaInput.Existing.ID
	}
	if f.sendErr != nil {
		return nil, f.sendErr
	}
	return &messenger.MessageResponse{ID: "m-media", ConversationID: conversationID, Content: caption, Attachments: []messenger.Attachment{{ID: "a1", Type: "image", Name: mediaInput.Filename, Size: int64(len(mediaInput.Data)), Mime: mediaInput.Mime}}, SentAt: "2026-01-01T00:00:00Z"}, nil
}
func (f *fakeBridge) BotEditMessage(_ context.Context, _, _, conversationID, messageID, content string, replyMarkup json.RawMessage, markupSet bool) (*messenger.MessageResponse, error) {
	f.editedContent = content
	f.editedMarkup = replyMarkup
	f.editedMarkupSet = markupSet
	return &messenger.MessageResponse{ID: messageID, ConversationID: conversationID, Content: content, SentAt: "2026-01-01T00:00:00Z"}, nil
}
func (f *fakeBridge) BotEditMessageReplyMarkup(_ context.Context, _, _, conversationID, messageID string, replyMarkup json.RawMessage) (*messenger.MessageResponse, error) {
	f.editedMarkup = replyMarkup
	f.editedMarkupSet = true
	return &messenger.MessageResponse{ID: messageID, ConversationID: conversationID, Content: "edited", SentAt: "2026-01-01T00:00:00Z"}, nil
}
func (f *fakeBridge) BotEditMessageCaption(_ context.Context, _, _, conversationID, messageID, caption string, replyMarkup json.RawMessage, markupSet bool) (*messenger.MessageResponse, error) {
	f.editedContent = caption
	f.editedMarkup = replyMarkup
	f.editedMarkupSet = markupSet
	return &messenger.MessageResponse{ID: messageID, ConversationID: conversationID, Content: caption, SentAt: "2026-01-01T00:00:00Z"}, nil
}
func (f *fakeBridge) BotEditMessageMedia(_ context.Context, _, _, conversationID, messageID string, mediaInput messenger.BotMediaInput, caption *string, replyMarkup json.RawMessage, markupSet bool) (*messenger.MessageResponse, error) {
	f.mediaKind = mediaInput.Kind
	f.mediaName = mediaInput.Filename
	f.mediaBytes = len(mediaInput.Data)
	if mediaInput.Existing != nil {
		f.mediaExisting = mediaInput.Existing.ID
	}
	if caption != nil {
		f.editedContent = *caption
	}
	f.editedMarkup = replyMarkup
	f.editedMarkupSet = markupSet
	return &messenger.MessageResponse{ID: messageID, ConversationID: conversationID, Content: f.editedContent, SentAt: "2026-01-01T00:00:00Z"}, nil
}
func (f *fakeBridge) BotCopyMessage(_ context.Context, _, _, target, source, messageID string, asForward bool, replyMarkup json.RawMessage) (*messenger.MessageResponse, error) {
	f.copyTarget = target
	f.copySource = source
	f.copyMessageID = messageID
	f.copyAsForward = asForward
	f.editedMarkup = replyMarkup
	return &messenger.MessageResponse{ID: "copied-1", ConversationID: target, Content: "copied", SentAt: "2026-01-01T00:00:00Z"}, nil
}
func (f *fakeBridge) BotDeleteMessages(_ context.Context, _, _, conversationID string, messageIDs []string) error {
	f.deletedMessages = messageIDs
	return nil
}
func (f *fakeBridge) BotResolveFileID(_ context.Context, _, fileID string) (*messenger.BotExistingAttachment, error) {
	if f.file != nil {
		return f.file, nil
	}
	return nil, &messenger.BotAPIError{Status: http.StatusBadRequest, Description: "file not found"}
}
func (f *fakeBridge) BotDownloadFile(_ context.Context, _, fileID string) ([]byte, *messenger.BotExistingAttachment, error) {
	if f.file != nil {
		return []byte("filedata"), f.file, nil
	}
	return nil, nil, &messenger.BotAPIError{Status: http.StatusNotFound, Description: "file not found"}
}
func (f *fakeBridge) BotEditRichMessage(_ context.Context, _, _, conversationID, messageID, content string, replyMarkup json.RawMessage, markupSet bool) (*messenger.MessageResponse, error) {
	f.editedRich = content
	f.editedMarkup = replyMarkup
	f.editedMarkupSet = markupSet
	if f.sendErr != nil {
		return nil, f.sendErr
	}
	return &messenger.MessageResponse{ID: messageID, ConversationID: conversationID, Type: "rich", Content: content, SentAt: "2026-01-01T00:00:00Z"}, nil
}

func (f *fakeBridge) BotUploadRichMedia(_ context.Context, _ string, media messenger.BotMediaInput) (string, error) {
	if f.sendErr != nil {
		return "", f.sendErr
	}
	if f.uploadedRichURL != "" {
		return f.uploadedRichURL, nil
	}
	return "/storage/v1/object/emojis/rich/test." + media.Kind, nil
}

func (f *fakeBridge) BotSendDraft(_ context.Context, _, _, _ string, draft messenger.BotDraftInput) error {
	if f.sendErr != nil {
		return f.sendErr
	}
	d := draft
	f.draft = &d
	return nil
}

func (f *fakeBridge) BotDeleteMessage(context.Context, string, string, string, string) error {
	return nil
}
func (f *fakeBridge) BotSendChatAction(context.Context, string, string, string, string) error {
	return nil
}
func (f *fakeBridge) BotGetChat(context.Context, string, string) (*messenger.BotChatInfo, error) {
	if f.chat != nil {
		return f.chat, nil
	}
	return &messenger.BotChatInfo{ID: "c1", Type: "private", UserID: "u1", Username: "alice"}, nil
}
func (f *fakeBridge) BotGetMessage(context.Context, string, string, string, string) (*messenger.MessageResponse, error) {
	return &messenger.MessageResponse{ID: "m1", ConversationID: "c1", Content: "edited"}, nil
}

func newTestContext(method string, body any) (*gin.Context, *httptest.ResponseRecorder) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	var reader *bytes.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/bot/"+method, reader)
	req.Header.Set("Content-Type", "application/json")
	c.Request = req
	c.Params = gin.Params{{Key: "method", Value: method}}
	c.Set("bot_id", "bot-1")
	c.Set("bot_user_id", "bot-user-1")
	c.Set("bot_username", "echo_bot")
	c.Set("bot_display_name", "Echo")
	c.Set("bot_description", "Echo bot")
	return c, w
}

func decode(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("unmarshal response: %v (%s)", err, w.Body.String())
	}
	return out
}

func TestGetMe(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("getMe", nil)
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	out := decode(t, w)
	if out["ok"] != true {
		t.Fatalf("unexpected response: %#v", out)
	}
	res := out["result"].(map[string]any)
	if res["id"] != "bot-user-1" || res["username"] != "echo_bot" || res["is_bot"] != true {
		t.Fatalf("unexpected getMe: %#v", res)
	}
}

func TestSendMessageFormatsHTMLAndReplies(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendMessage", map[string]any{
		"chat_id":             "conv-1",
		"text":                "<b>Hello</b>",
		"parse_mode":          "HTML",
		"reply_to_message_id": "prev-1",
		"client_id":           "cid-1",
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.sentContent != "[b]Hello[/b]" {
		t.Fatalf("wire content=%q", bridge.sentContent)
	}
	if bridge.sentChat != "conv-1" || bridge.sentReplyTo == nil || *bridge.sentReplyTo != "prev-1" || bridge.sentClient != "cid-1" {
		t.Fatalf("unexpected call: %#v", bridge)
	}
	out := decode(t, w)
	res := out["result"].(map[string]any)
	if res["text"] != "Hello" || res["message_id"] != "m1" {
		t.Fatalf("unexpected message result: %#v", res)
	}
	from := res["from"].(map[string]any)
	if from["is_bot"] != true || from["username"] != "echo_bot" {
		t.Fatalf("unexpected from: %#v", from)
	}
}

func TestSendMessageMissingText(t *testing.T) {
	h := NewHandler(nil, &fakeBridge{})
	c, w := newTestContext("sendMessage", map[string]any{"chat_id": "conv-1"})
	h.Handle(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	out := decode(t, w)
	if out["ok"] != false || out["error_code"].(float64) != 400 {
		t.Fatalf("unexpected error: %#v", out)
	}
}

func TestSendMessageMapsBridgeError(t *testing.T) {
	bridge := &fakeBridge{sendErr: &messenger.BotAPIError{Status: http.StatusForbidden, Description: "bot is not a member"}}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendMessage", map[string]any{"chat_id": "conv-1", "text": "hi"})
	h.Handle(c)
	if w.Code != http.StatusForbidden {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	out := decode(t, w)
	if out["description"] != "bot is not a member" {
		t.Fatalf("unexpected error: %#v", out)
	}
}

func TestGetChatAndUnknownMethod(t *testing.T) {
	h := NewHandler(nil, &fakeBridge{})
	c, w := newTestContext("getChat", map[string]any{"chat_id": "c1"})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("getChat status=%d body=%s", w.Code, w.Body.String())
	}
	out := decode(t, w)
	res := out["result"].(map[string]any)
	if res["id"] != "c1" || res["type"] != "private" {
		t.Fatalf("unexpected chat: %#v", res)
	}

	c2, w2 := newTestContext("nope", nil)
	h.Handle(c2)
	if w2.Code != http.StatusNotFound {
		t.Fatalf("unknown method status=%d", w2.Code)
	}
	if decode(t, w2)["ok"] != false {
		t.Fatal("expected ok=false")
	}
}

func TestWriteBridgeErrorNonBotErrorHidesDetails(t *testing.T) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	writeBridgeError(c, errors.New("secret db failure"))
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status=%d", w.Code)
	}
	if out := decode(t, w); out["description"] != "Internal server error" {
		t.Fatalf("leaked error: %#v", out)
	}
}

func TestSetAndGetMyCommands(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mock.ExpectExec(`UPDATE bots SET commands = \$2::jsonb WHERE id = \$1`).
		WithArgs("bot-1", `[{"command":"start","description":"Start","takes_args":false},{"command":"echo","description":"Echo","takes_args":true}]`).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery(`SELECT COALESCE\(commands, '\[\]'::jsonb\) FROM bots WHERE id = \$1`).
		WithArgs("bot-1").
		WillReturnRows(sqlmock.NewRows([]string{"commands"}).AddRow([]byte(`[{"command":"start","description":"Start","takes_args":false},{"command":"echo","description":"Echo","takes_args":true}]`)))

	h := NewHandler(bots.NewService(db, nil), &fakeBridge{})
	c, w := newTestContext("setMyCommands", map[string]any{
		"commands": []any{map[string]any{"command": "/start", "description": "Start"}, map[string]any{"command": "echo", "description": "Echo", "takes_args": true}},
	})
	h.Handle(c)
	if w.Code != http.StatusOK || decode(t, w)["ok"] != true {
		t.Fatalf("setMyCommands status=%d body=%s", w.Code, w.Body.String())
	}

	c2, w2 := newTestContext("getMyCommands", nil)
	h.Handle(c2)
	if w2.Code != http.StatusOK {
		t.Fatalf("getMyCommands status=%d body=%s", w2.Code, w2.Body.String())
	}
	res := decode(t, w2)["result"].([]any)
	if len(res) != 2 || res[0].(map[string]any)["command"] != "start" || res[1].(map[string]any)["takes_args"] != true {
		t.Fatalf("unexpected commands: %#v", res)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

func TestSendMessageRejectsInvalidReplyMarkup(t *testing.T) {
	h := NewHandler(nil, &fakeBridge{})
	c, w := newTestContext("sendMessage", map[string]any{
		"chat_id":      "conv-1",
		"text":         "hi",
		"reply_markup": map[string]any{"inline_keyboard": []any{map[string]any{"text": "x", "url": "javascript:1"}}},
	})
	h.Handle(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
}

func TestSendPhotoMultipart(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	gin.SetMode(gin.TestMode)
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	_ = writer.WriteField("chat_id", "conv-1")
	_ = writer.WriteField("caption", "<b>pic</b>")
	_ = writer.WriteField("parse_mode", "HTML")
	part, _ := writer.CreateFormFile("photo", "cat.png")
	_, _ = part.Write([]byte("not-a-real-png"))
	_ = writer.Close()

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/bot/sendPhoto", &body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	c.Request = req
	c.Params = gin.Params{{Key: "method", Value: "sendPhoto"}}
	c.Set("bot_id", "bot-1")
	c.Set("bot_user_id", "bot-user-1")
	c.Set("bot_username", "echo_bot")

	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.mediaKind != "photo" || bridge.mediaName != "cat.png" || bridge.mediaBytes == 0 {
		t.Fatalf("unexpected media input: %#v", bridge)
	}
	out := decode(t, w)
	res := out["result"].(map[string]any)
	atts, ok := res["attachments"].([]any)
	if !ok || len(atts) != 1 {
		t.Fatalf("expected attachment in result: %#v", res)
	}
}

func TestEditMessageTextWithReplyMarkup(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("editMessageText", map[string]any{
		"chat_id":      "conv-1",
		"message_id":   "m-1",
		"text":         "<b>new</b>",
		"parse_mode":   "HTML",
		"reply_markup": map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Go", "callback_data": "go"}}}},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.editedContent != "[b]new[/b]" || !bridge.editedMarkupSet || len(bridge.editedMarkup) == 0 {
		t.Fatalf("unexpected edit: %#v", bridge)
	}
}

func TestEditMessageReplyMarkupRemovesKeyboard(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("editMessageReplyMarkup", map[string]any{
		"chat_id":    "conv-1",
		"message_id": "m-1",
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if !bridge.editedMarkupSet || len(bridge.editedMarkup) != 0 {
		t.Fatalf("expected cleared markup: %#v", bridge)
	}
}

func TestEditMessageReplyMarkupRejectsNonInline(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("editMessageReplyMarkup", map[string]any{
		"chat_id":      "conv-1",
		"message_id":   "m-1",
		"reply_markup": map[string]any{"reply_keyboard": [][]map[string]any{{{"text": "A"}}}},
	})
	h.Handle(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
}

func TestEditMessageCaption(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("editMessageCaption", map[string]any{
		"chat_id": "conv-1", "message_id": "m-1", "caption": "<i>cap</i>", "parse_mode": "HTML",
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.editedContent != "[i]cap[/i]" {
		t.Fatalf("unexpected caption: %q", bridge.editedContent)
	}
}

func TestEditMessageMediaByFileID(t *testing.T) {
	bridge := &fakeBridge{file: &messenger.BotExistingAttachment{ID: "f1", URL: "u1/messenger/a.jpg", Type: "image", Name: "a.jpg", Size: 10, Mime: "image/jpeg"}}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("editMessageMedia", map[string]any{
		"chat_id": "conv-1", "message_id": "m-1",
		"media": map[string]any{"type": "photo", "media": "f1", "caption": "hello"},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.mediaKind != "photo" || bridge.mediaExisting != "f1" || bridge.editedContent != "hello" {
		t.Fatalf("unexpected media edit: %#v", bridge)
	}
}

func TestGetFile(t *testing.T) {
	bridge := &fakeBridge{file: &messenger.BotExistingAttachment{ID: "f1", URL: "u1/messenger/a.jpg", Type: "image", Name: "a.jpg", Size: 10, Mime: "image/jpeg"}}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("getFile", map[string]any{"file_id": "f1"})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	res := decode(t, w)["result"].(map[string]any)
	if res["file_id"] != "f1" || res["file_path"] != "/api/v1/bot/file/f1" || res["size"] != float64(10) {
		t.Fatalf("unexpected getFile: %#v", res)
	}
}

func TestSendPhotoByFileID(t *testing.T) {
	bridge := &fakeBridge{file: &messenger.BotExistingAttachment{ID: "f1", URL: "u1/messenger/a.jpg", Type: "image", Name: "a.jpg", Size: 10, Mime: "image/jpeg"}}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendPhoto", map[string]any{"chat_id": "conv-1", "photo": "f1"})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.mediaExisting != "f1" || bridge.mediaKind != "photo" {
		t.Fatalf("unexpected sendPhoto: %#v", bridge)
	}
}

func TestForwardMessage(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("forwardMessage", map[string]any{
		"chat_id": "target-1", "from_chat_id": "source-1", "message_id": "m-1",
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if !bridge.copyAsForward || bridge.copyTarget != "target-1" || bridge.copySource != "source-1" || bridge.copyMessageID != "m-1" {
		t.Fatalf("unexpected forward: %#v", bridge)
	}
}

func TestCopyMessage(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("copyMessage", map[string]any{
		"chat_id": "target-1", "from_chat_id": "source-1", "message_id": "m-1",
		"reply_markup": map[string]any{"inline_keyboard": [][]map[string]any{{{"text": "Go", "callback_data": "go"}}}},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	res := decode(t, w)["result"].(map[string]any)
	if res["message_id"] != "copied-1" || bridge.copyAsForward || len(bridge.editedMarkup) == 0 {
		t.Fatalf("unexpected copy: %#v / %#v", res, bridge)
	}
}

func TestDeleteMessages(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("deleteMessages", map[string]any{
		"chat_id": "conv-1", "message_ids": []string{"m-1", "m-2"},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if len(bridge.deletedMessages) != 2 || bridge.deletedMessages[0] != "m-1" {
		t.Fatalf("unexpected deleteMessages: %#v", bridge.deletedMessages)
	}
}

func TestMessageResultStickerExposesCompactStickerAndOmitsEmptyText(t *testing.T) {
	msg := &messenger.MessageResponse{
		ID: "m-sticker", ConversationID: "conv-1", Type: "sticker", Content: "",
		Payload: json.RawMessage(`{"sticker_id":"s-1","pack_id":"p-1","image_url":"u1/p/cat.webp","name":"cat","is_animated":true}`),
		SentAt:  "2026-01-01T00:00:00Z",
	}
	res := messageResult(msg, botCtx{UserID: "bot-user-1", Username: "echo_bot"})
	if res["type"] != "sticker" {
		t.Fatalf("type=%v", res["type"])
	}
	if _, has := res["text"]; has {
		t.Fatalf("sticker response must omit empty text: %#v", res)
	}
	sticker, ok := res["sticker"].(map[string]any)
	if !ok {
		t.Fatalf("missing sticker: %#v", res)
	}
	if sticker["id"] != "s-1" || sticker["pack_id"] != "p-1" || sticker["name"] != "cat" || sticker["animated"] != true {
		t.Fatalf("unexpected sticker: %#v", sticker)
	}
	if sticker["url"] != "/storage/v1/object/emojis/u1/p/cat.webp" {
		t.Fatalf("unexpected sticker url: %v", sticker["url"])
	}
}

func TestSendMessageWithCustomEmojiEntities(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendMessage", map[string]any{
		"chat_id": "conv-1",
		"text":    "hi 😺",
		"entities": []any{
			map[string]any{"type": "custom_emoji", "offset": 3, "length": 2, "id": "30000000-0000-0000-0000-000000000001"},
		},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.sentContent != "hi [e:30000000-0000-0000-0000-000000000001]" {
		t.Fatalf("sent content=%q", bridge.sentContent)
	}
	res := decode(t, w)["result"].(map[string]any)
	entities, ok := res["entities"].([]any)
	if !ok || len(entities) != 1 {
		t.Fatalf("expected custom emoji entity in result, got %#v", res)
	}
	ent := entities[0].(map[string]any)
	if ent["type"] != "custom_emoji" || ent["id"] != "30000000-0000-0000-0000-000000000001" {
		t.Fatalf("unexpected entity: %#v", ent)
	}
}

func TestSendMessageEntitiesRejectParseModeCombo(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendMessage", map[string]any{
		"chat_id":    "conv-1",
		"text":       "hi",
		"parse_mode": "HTML",
		"entities":   []any{map[string]any{"type": "bold", "offset": 0, "length": 2}},
	})
	h.Handle(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.sentContent != "" {
		t.Fatalf("bridge should not be called, got %q", bridge.sentContent)
	}
}

func TestEditMessageTextWithEntities(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("editMessageText", map[string]any{
		"chat_id":    "conv-1",
		"message_id": "m-1",
		"text":       "x 😺",
		"entities": []any{
			map[string]any{"type": "custom_emoji", "offset": 2, "length": 2, "id": "em-1"},
		},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.editedContent != "x [e:em-1]" {
		t.Fatalf("edited=%q", bridge.editedContent)
	}
}

func TestSendPhotoCaptionEntities(t *testing.T) {
	bridge := &fakeBridge{file: &messenger.BotExistingAttachment{ID: "f1", URL: "u1/messenger/a.jpg", Type: "image", Name: "a.jpg", Size: 10, Mime: "image/jpeg"}}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendPhoto", map[string]any{
		"chat_id": "conv-1",
		"photo":   "f1",
		"caption": "pic 😺",
		"caption_entities": []any{
			map[string]any{"type": "custom_emoji", "offset": 4, "length": 2, "id": "em-1"},
		},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.mediaExisting != "f1" || bridge.mediaKind != "photo" {
		t.Fatalf("unexpected media: %#v", bridge)
	}
}

func TestSendStickerByID(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendSticker", map[string]any{
		"chat_id":   "conv-1",
		"sticker":   "30000000-0000-0000-0000-000000000001",
		"client_id": "c-st",
		"reply_markup": map[string]any{
			"inline_keyboard": [][]map[string]any{{{"text": "Go", "callback_data": "go"}}},
		},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.stickerID != "30000000-0000-0000-0000-000000000001" {
		t.Fatalf("sticker=%q", bridge.stickerID)
	}
	res := decode(t, w)["result"].(map[string]any)
	sticker, ok := res["sticker"].(map[string]any)
	if !ok || sticker["id"] != "30000000-0000-0000-0000-000000000001" || sticker["name"] != "cat" {
		t.Fatalf("unexpected sticker result: %#v", res)
	}
	if _, has := res["text"]; has {
		t.Fatalf("sticker result must omit empty text: %#v", res)
	}
}

func TestSendStickerRequiresSticker(t *testing.T) {
	h := NewHandler(nil, &fakeBridge{})
	c, w := newTestContext("sendSticker", map[string]any{"chat_id": "conv-1"})
	h.Handle(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
}

func TestSendMediaGroupParsesItemsAndCaptions(t *testing.T) {
	bridge := &fakeBridge{file: &messenger.BotExistingAttachment{ID: "f1", URL: "u1/messenger/a.jpg", Type: "image", Name: "a.jpg", Size: 10, Mime: "image/jpeg"}}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendMediaGroup", map[string]any{
		"chat_id": "conv-1",
		"media": []any{
			map[string]any{"type": "photo", "media": "f1", "caption": "<b>one</b>", "parse_mode": "HTML"},
			map[string]any{"type": "video", "media": "f1", "caption": "two"},
		},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if len(bridge.mediaGroupItems) != 2 {
		t.Fatalf("expected 2 media items, got %#v", bridge.mediaGroupItems)
	}
	if bridge.mediaGroupItems[0].Media.Kind != "photo" || bridge.mediaGroupItems[0].Caption != "[b]one[/b]" {
		t.Fatalf("unexpected first item: %#v", bridge.mediaGroupItems[0])
	}
	if bridge.mediaGroupItems[1].Media.Kind != "video" || bridge.mediaGroupItems[1].Caption != "two" {
		t.Fatalf("unexpected second item: %#v", bridge.mediaGroupItems[1])
	}
	res := decode(t, w)["result"].(map[string]any)
	atts, ok := res["attachments"].([]any)
	if !ok || len(atts) != 2 {
		t.Fatalf("expected album attachments in result: %#v", res)
	}
}

func TestSendMediaGroupValidation(t *testing.T) {
	h := NewHandler(nil, &fakeBridge{})
	for _, tc := range []struct {
		name  string
		media any
	}{
		{"one item", []any{map[string]any{"type": "photo", "media": "f1"}}},
		{"too many", func() []any {
			out := make([]any, 11)
			for i := range out {
				out[i] = map[string]any{"type": "photo", "media": "f1"}
			}
			return out
		}()},
		{"bad type", []any{
			map[string]any{"type": "audio", "media": "f1"},
			map[string]any{"type": "photo", "media": "f1"},
		}},
		{"missing media", []any{
			map[string]any{"type": "photo"},
			map[string]any{"type": "photo", "media": "f1"},
		}},
		{"caption entities without caption", []any{
			map[string]any{"type": "photo", "media": "f1", "caption_entities": []any{map[string]any{"type": "bold", "offset": 0, "length": 1}}},
			map[string]any{"type": "photo", "media": "f1"},
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, w := newTestContext("sendMediaGroup", map[string]any{"chat_id": "conv-1", "media": tc.media})
			h.Handle(c)
			if w.Code != http.StatusBadRequest {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
		})
	}
}

func TestSendRichMessageMarkdownCompiles(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendRichMessage", map[string]any{
		"chat_id": "conv-1",
		"rich_message": map[string]any{
			"markdown": "# Заголовок\n\nТекст **жирный**\n\n- один\n- два\n\n<g6-button-row align=\"center\"><g6-button type=\"url\" url=\"https://example.com\">Сайт</g6-button></g6-button-row>",
		},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.richContent == "" {
		t.Fatal("rich content was not passed to the bridge")
	}
	var msg struct {
		Version int `json:"v"`
		Blocks  []struct {
			Type    string `json:"type"`
			Text    string `json:"text"`
			Buttons []struct {
				Text string `json:"text"`
				URL  string `json:"url"`
			} `json:"buttons"`
		} `json:"blocks"`
	}
	if err := json.Unmarshal([]byte(bridge.richContent), &msg); err != nil {
		t.Fatalf("canonical rich JSON: %v (%s)", err, bridge.richContent)
	}
	if msg.Version != 1 || len(msg.Blocks) != 4 {
		t.Fatalf("unexpected blocks: %#v", msg)
	}
	res := decode(t, w)["result"].(map[string]any)
	if res["type"] != "rich" || res["text"] != "Заголовок Текст жирный один два Сайт" {
		t.Fatalf("unexpected rich message result: %#v", res)
	}
}

func TestSendRichMessageRejectsInvalid(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	cases := []map[string]any{
		{"chat_id": "conv-1"},
		{"chat_id": "conv-1", "rich_message": map[string]any{}},
		{"chat_id": "conv-1", "rich_message": map[string]any{"markdown": "hi", "html": "hi"}},
		{"chat_id": "conv-1", "rich_message": map[string]any{"blocks": []any{map[string]any{"type": "image", "url": "javascript:1"}}}},
	}
	for i, body := range cases {
		c, w := newTestContext("sendRichMessage", body)
		h.Handle(c)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("case %d: status=%d body=%s", i, w.Code, w.Body.String())
		}
	}
	if bridge.richContent != "" {
		t.Fatal("invalid rich message should not reach bridge")
	}
}

func TestSendRichMessageBlocksAndStringPayload(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendRichMessage", map[string]any{
		"chat_id":      "conv-1",
		"rich_message": `{"blocks":[{"type":"paragraph","text":"Привет"},{"type":"image","url":"https://example.com/a.jpg","caption":"Фото"}]}`,
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.richContent == "" || !json.Valid([]byte(bridge.richContent)) {
		t.Fatalf("invalid canonical content: %q", bridge.richContent)
	}
}

func TestRawJSONParamParsesMultipartJSONString(t *testing.T) {
	raw := rawJSONParam(map[string]any{
		"reply_markup": `{"inline_keyboard":[[{"text":"Pay","drops_payment_id":"55555555-5555-5555-5555-555555555555"}]]}`,
	}, "reply_markup")
	if len(raw) == 0 || raw[0] != '{' {
		t.Fatalf("expected JSON object from multipart string, got %q", string(raw))
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		t.Fatalf("unmarshal parsed raw: %v", err)
	}
}

func TestEditMessageTextWithRichMessage(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("editMessageText", map[string]any{
		"chat_id":    "conv-1",
		"message_id": "m-1",
		"rich_message": map[string]any{
			"blocks": []map[string]any{{"type": "paragraph", "text": "обновлено"}},
		},
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if !strings.Contains(bridge.editedRich, `"paragraph"`) || !strings.Contains(bridge.editedRich, "обновлено") {
		t.Fatalf("rich edit content: %q", bridge.editedRich)
	}
	out := decode(t, w)
	res := out["result"].(map[string]any)
	if _, ok := res["rich_message"]; !ok {
		t.Fatalf("expected rich_message in result: %#v", res)
	}
}

func TestSendMessageDraftAndRichDraft(t *testing.T) {
	bridge := &fakeBridge{}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendMessageDraft", map[string]any{
		"chat_id": "conv-1", "draft_id": "d1", "text": "<b>пишу</b>", "parse_mode": "HTML", "can_stop": true,
	})
	h.Handle(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if bridge.draft == nil || bridge.draft.DraftID != "d1" || bridge.draft.Content != "[b]пишу[/b]" || !bridge.draft.CanStop {
		t.Fatalf("draft: %#v", bridge.draft)
	}
	bridge2 := &fakeBridge{}
	h2 := NewHandler(nil, bridge2)
	c2, w2 := newTestContext("sendRichMessageDraft", map[string]any{
		"chat_id": "conv-1", "draft_id": "d2", "can_stop": true,
		"rich_message": map[string]any{"blocks": []map[string]any{{"type": "thinking", "text": "думаю"}}},
	})
	h2.Handle(c2)
	if w2.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w2.Code, w2.Body.String())
	}
	if bridge2.draft == nil || bridge2.draft.Type != "rich" || !strings.Contains(bridge2.draft.Content, `"thinking"`) {
		t.Fatalf("rich draft: %#v", bridge2.draft)
	}
}

func TestSendRichMessageResolvesMediaReferences(t *testing.T) {
	bridge := &fakeBridge{uploadedRichURL: "/storage/v1/object/emojis/rich/out.txt"}
	h := NewHandler(nil, bridge)
	c, w := newTestContext("sendRichMessage", map[string]any{
		"chat_id": "conv-1",
		"rich_message": map[string]any{
			"blocks": []map[string]any{
				{"type": "image", "url": "g6://photo?id=pic"},
				{"type": "document", "url": "g6://document?id=doc", "name": "report.txt"},
			},
			"media": []map[string]any{
				{"id": "pic", "type": "photo", "media": "https://example.com/pic.jpg"},
				{"id": "doc", "type": "document", "media": "attach://file0"},
			},
		},
	})
	h.Handle(c)
	// No multipart body: attach://file0 fails, which proves the media resolver ran.
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected attach error without multipart, status=%d body=%s", w.Code, w.Body.String())
	}

	// Now with a real multipart upload.
	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	_ = writer.WriteField("chat_id", "conv-1")
	_ = writer.WriteField("rich_message", `{"blocks":[{"type":"image","url":"g6://photo?id=pic"},{"type":"document","url":"g6://document?id=doc","name":"report.txt"}],"media":[{"id":"pic","type":"photo","media":"https://example.com/pic.jpg"},{"id":"doc","type":"document","media":"attach://file0","name":"report.txt"}]}`)
	part, _ := writer.CreateFormFile("file0", "report.txt")
	_, _ = part.Write([]byte("hello document"))
	_ = writer.Close()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/bot/sendRichMessage", body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	gin.SetMode(gin.TestMode)
	w2 := httptest.NewRecorder()
	c2, _ := gin.CreateTestContext(w2)
	c2.Request = req
	c2.Params = gin.Params{{Key: "method", Value: "sendRichMessage"}}
	c2.Set("bot_id", "bot-1")
	c2.Set("bot_user_id", "bot-user-1")
	c2.Set("bot_username", "echo_bot")
	h.Handle(c2)
	if w2.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w2.Code, w2.Body.String())
	}
	if !strings.Contains(bridge.richContent, "https://example.com/pic.jpg") || !strings.Contains(bridge.richContent, bridge.uploadedRichURL) {
		t.Fatalf("resolved rich content: %s", bridge.richContent)
	}
	if strings.Contains(bridge.richContent, "g6://") || strings.Contains(bridge.richContent, "gomo6://") || strings.Contains(bridge.richContent, "tg://") {
		t.Fatalf("unresolved media refs remain: %s", bridge.richContent)
	}
}

func TestGetUpdatesRejectsInvalidAllowedUpdates(t *testing.T) {
	h := NewHandler(nil, &fakeBridge{})
	c, w := newTestContext("getUpdates", map[string]any{
		"allowed_updates": []string{"message", "not_a_real_update"},
	})
	h.Handle(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if w.Header().Get("X-Gomo6-Bot-Api-Version") != bots.APIVersion {
		t.Fatalf("missing version header: %q", w.Header().Get("X-Gomo6-Bot-Api-Version"))
	}
}

func TestSendPhotoInvalidURLReturns400(t *testing.T) {
	h := NewHandler(nil, &fakeBridge{})
	c, w := newTestContext("sendPhoto", map[string]any{
		"chat_id": "conv-1",
		"photo":   "http://",
	})
	h.Handle(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
}

func TestSetMyProfilePhotoMissingPhotoReturns400(t *testing.T) {
	h := NewHandler(nil, &fakeBridge{})
	c, w := newTestContext("setMyProfilePhoto", map[string]any{})
	h.Handle(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
}
