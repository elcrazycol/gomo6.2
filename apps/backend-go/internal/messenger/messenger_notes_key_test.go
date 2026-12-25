package messenger

import (
	"database/sql"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

// ─── Notes key backup ───────────────────────────────────────────────────────

func TestGetNotesKey_Absent(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/notes-key", nil)
	c.Set("claims", claims)

	mock.ExpectQuery(`SELECT payload, updated_at FROM messenger_notes_keys WHERE user_id = \$1`).
		WithArgs(testUser1).
		WillReturnError(sql.ErrNoRows)

	handler.GetNotesKey(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if data["payload"] != nil {
		t.Fatalf("expected null payload, got %v", data["payload"])
	}
}

func TestGetNotesKey_Present(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewGETContext("/api/v1/messenger/notes-key", nil)
	c.Set("claims", claims)

	blob := "e2ekey1:eyJ2IjoxfQ=="
	mock.ExpectQuery(`SELECT payload, updated_at FROM messenger_notes_keys WHERE user_id = \$1`).
		WithArgs(testUser1).
		WillReturnRows(sqlmock.NewRows([]string{"payload", "updated_at"}).
			AddRow(blob, "2026-12-25T10:00:00Z"))

	handler.GetNotesKey(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if data["payload"] != blob {
		t.Fatalf("expected blob %q, got %v", blob, data["payload"])
	}
}

func TestPutNotesKey_Success(t *testing.T) {
	handler, mock := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	blob := "e2ekey1:eyJ2IjoxfQ=="
	c, w := testutil.NewPUTContext("/api/v1/messenger/notes-key", PutNotesKeyRequest{Payload: blob}, claims, nil)

	mock.ExpectQuery(`INSERT INTO messenger_notes_keys`).
		WithArgs(testUser1, blob).
		WillReturnRows(sqlmock.NewRows([]string{"updated_at"}).AddRow(time.Now().UTC().Format(time.RFC3339)))

	handler.PutNotesKey(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	data, err := stripJSON(w.Body.Bytes())
	if err != nil {
		t.Fatalf("failed to unmarshal: %v", err)
	}
	if data["saved"] != true {
		t.Fatalf("expected saved=true, got %v", data["saved"])
	}
}

func TestPutNotesKey_RejectsMissingMarker(t *testing.T) {
	handler, _ := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	c, w := testutil.NewPUTContext("/api/v1/messenger/notes-key", PutNotesKeyRequest{Payload: "plain key"}, claims, nil)

	handler.PutNotesKey(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestPutNotesKey_RejectsOversized(t *testing.T) {
	handler, _ := setupMessengerHandler(t)

	claims := &auth.Claims{UserID: testUser1, Username: "testuser"}
	blob := "e2ekey1:" + strings.Repeat("A", maxNotesKeyLen)
	c, w := testutil.NewPUTContext("/api/v1/messenger/notes-key", map[string]string{"payload": blob}, claims, nil)

	handler.PutNotesKey(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}
