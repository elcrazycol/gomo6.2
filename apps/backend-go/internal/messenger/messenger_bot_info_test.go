package messenger

import (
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

func TestGetConversationBotInfo_BotWithCommands(t *testing.T) {
	handler, mock := setupMessengerHandler(t)
	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContextWithParams("/api/v1/messenger/conversations/"+testConv1+"/bot", nil, map[string]string{"id": testConv1})
	c.Set("claims", claims)

	expectConversationAccess(mock, testConv1, testUser1, testUser2, false, false, false, "server")
	mock.ExpectQuery(`SELECT b\.username, COALESCE\(b\.display_name`).
		WithArgs(testConv1, testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"username", "display_name", "description", "commands"}).
			AddRow("echo_bot", "Echo", "Echo bot", []byte(`[{"command":"start","description":"Start"}]`)))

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
}
