package gifts

import (
	"net/http"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/testutil"
)

func TestSetGiftPinned_InvalidID(t *testing.T) {
	handler, _ := setupGiftUpgradeHandler(t)
	claims := &auth.Claims{UserID: giftOwnerID}

	c, w := testutil.NewPUTContext("/api/v1/gifts/not-a-uuid/pin", map[string]interface{}{"pinned": true}, claims, map[string]string{"giftRecordID": "not-a-uuid"})
	handler.SetGiftPinned(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestSetGiftPinned_MissingBodyField(t *testing.T) {
	handler, _ := setupGiftUpgradeHandler(t)
	claims := &auth.Claims{UserID: giftOwnerID}

	c, w := testutil.NewPUTContext("/api/v1/gifts/"+giftRecordUUID+"/pin", map[string]interface{}{}, claims, map[string]string{"giftRecordID": giftRecordUUID})
	handler.SetGiftPinned(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestSetGiftPinned_Success(t *testing.T) {
	handler, mock := setupGiftUpgradeHandler(t)
	claims := &auth.Claims{UserID: giftOwnerID}

	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT id::text FROM users WHERE id = \$1 FOR UPDATE`).
		WithArgs(giftOwnerID).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(giftOwnerID))
	mock.ExpectQuery(`SELECT recipient_id::text FROM user_gifts WHERE id = \$1`).
		WithArgs(giftRecordUUID).
		WillReturnRows(sqlmock.NewRows([]string{"recipient_id"}).AddRow(giftOwnerID))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM user_gifts`).
		WithArgs(giftOwnerID, giftRecordUUID).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(2))
	mock.ExpectExec(`UPDATE user_gifts\s+SET is_pinned = TRUE`).
		WithArgs(giftRecordUUID).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	c, w := testutil.NewPUTContext("/api/v1/gifts/"+giftRecordUUID+"/pin", map[string]interface{}{"pinned": true}, claims, map[string]string{"giftRecordID": giftRecordUUID})
	handler.SetGiftPinned(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if !contains(w.Body.String(), `"is_pinned":true`) {
		t.Fatalf("expected is_pinned=true in body, got %s", w.Body.String())
	}
}

func TestSetGiftPinned_LimitReached(t *testing.T) {
	handler, mock := setupGiftUpgradeHandler(t)
	claims := &auth.Claims{UserID: giftOwnerID}

	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT id::text FROM users WHERE id = \$1 FOR UPDATE`).
		WithArgs(giftOwnerID).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(giftOwnerID))
	mock.ExpectQuery(`SELECT recipient_id::text FROM user_gifts WHERE id = \$1`).
		WithArgs(giftRecordUUID).
		WillReturnRows(sqlmock.NewRows([]string{"recipient_id"}).AddRow(giftOwnerID))
	mock.ExpectQuery(`SELECT COUNT\(\*\) FROM user_gifts`).
		WithArgs(giftOwnerID, giftRecordUUID).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(MaxPinnedGifts))

	c, w := testutil.NewPUTContext("/api/v1/gifts/"+giftRecordUUID+"/pin", map[string]interface{}{"pinned": true}, claims, map[string]string{"giftRecordID": giftRecordUUID})
	handler.SetGiftPinned(c)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", w.Code, w.Body.String())
	}
}

func TestSetGiftPinned_ForeignGiftForbidden(t *testing.T) {
	handler, mock := setupGiftUpgradeHandler(t)
	claims := &auth.Claims{UserID: giftOwnerID}

	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT id::text FROM users WHERE id = \$1 FOR UPDATE`).
		WithArgs(giftOwnerID).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(giftOwnerID))
	mock.ExpectQuery(`SELECT recipient_id::text FROM user_gifts WHERE id = \$1`).
		WithArgs(giftRecordUUID).
		WillReturnRows(sqlmock.NewRows([]string{"recipient_id"}).AddRow("someone-else"))

	c, w := testutil.NewPUTContext("/api/v1/gifts/"+giftRecordUUID+"/pin", map[string]interface{}{"pinned": true}, claims, map[string]string{"giftRecordID": giftRecordUUID})
	handler.SetGiftPinned(c)

	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d: %s", w.Code, w.Body.String())
	}
}

func TestSetGiftNickname_Success(t *testing.T) {
	handler, mock := setupGiftUpgradeHandler(t)
	claims := &auth.Claims{UserID: giftOwnerID}

	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT id::text FROM users WHERE id = \$1 FOR UPDATE`).
		WithArgs(giftOwnerID).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(giftOwnerID))
	mock.ExpectQuery(`SELECT recipient_id::text FROM user_gifts WHERE id = \$1`).
		WithArgs(giftRecordUUID).
		WillReturnRows(sqlmock.NewRows([]string{"recipient_id"}).AddRow(giftOwnerID))
	mock.ExpectExec(`UPDATE user_gifts\s+SET in_nickname = FALSE\s+WHERE recipient_id`).
		WithArgs(giftOwnerID, giftRecordUUID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE user_gifts SET in_nickname = TRUE WHERE id = \$1`).
		WithArgs(giftRecordUUID).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	c, w := testutil.NewPUTContext("/api/v1/gifts/"+giftRecordUUID+"/nickname", map[string]interface{}{"in_nickname": true}, claims, map[string]string{"giftRecordID": giftRecordUUID})
	handler.SetGiftNickname(c)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if !contains(w.Body.String(), `"in_nickname":true`) {
		t.Fatalf("expected in_nickname=true in body, got %s", w.Body.String())
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}
