package messenger

import (
	"context"
	"database/sql"
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

func TestGetConversationBotInfo_NotBot(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/conversations/"+testConv1+"/bot", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	mock.ExpectQuery(`SELECT b\.username, COALESCE\(b\.display_name`).
		WithArgs(testConv1, testUser1).
		WillReturnError(sql.ErrNoRows)

	handler.GetConversationBotInfo(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if data["is_bot"] != false {
		t.Fatalf("expected is_bot=false, got %#v", data)
	}
}

func TestBotGetChat_HidesPrivateOnlineStatus(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	mock.ExpectQuery(`SELECT COALESCE\(c\.is_group, false\), COALESCE\(c\.is_notes, false\)`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{
			"is_group", "is_notes", "is_service", "peer_id", "username", "display_name", "avatar", "is_online",
		}).AddRow(false, false, false, testUser2, "bob", "Bob", nil, true))
	privacyRows := sqlmock.NewRows([]string{
		"user_id", "private_profile", "private_hide_avatar", "private_hide_stats",
		"show_online_status", "preset", "anonymous_mode", "visibility", "blocked", "blocked_by_me",
	}).AddRow(testUser2, false, false, false, false, "custom", false,
		[]byte(`{"online_visibility":"nobody"}`), false, false)
	mock.ExpectQuery(`SELECT u\.id::text, COALESCE\(ps\.private_profile, false\)`).
		WithArgs(sqlmock.AnyArg(), testUser1).
		WillReturnRows(privacyRows)

	info, err := handler.BotGetChat(context.Background(), testUser1, testConv1)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if info.IsOnline {
		t.Fatal("hidden online status must not be exposed to a bot")
	}
}

func TestGetConversationBotInfo_BotWithCommands(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/conversations/"+testConv1+"/bot", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	mock.ExpectQuery(`SELECT b\.username, COALESCE\(b\.display_name`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"username", "display_name", "description", "commands", "menu_button"}).
			AddRow("echo_bot", "Echo", "Echo bot", []byte(`[{"command":"start","description":"Start"}]`), []byte(`{"type":"web_app","text":"Открыть","web_app":{"url":"https://app.example.com/mini"}}`)))

	handler.GetConversationBotInfo(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if data["is_bot"] != true || data["username"] != "echo_bot" {
		t.Fatalf("unexpected response: %#v", data)
	}
	cmds, ok := data["commands"].([]interface{})
	if !ok || len(cmds) != 1 {
		t.Fatalf("unexpected commands: %#v", data["commands"])
	}
	menu, ok := data["menu_button"].(map[string]interface{})
	if !ok || menu["type"] != "web_app" || menu["text"] != "Открыть" {
		t.Fatalf("unexpected menu_button: %#v", data["menu_button"])
	}
}
