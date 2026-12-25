package handlers

import (
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

func TestStripFeedAuthorPrivacy_RedactsAnonymousAuthorID(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	rows := sqlmock.NewRows([]string{
		"user_id", "private_profile", "private_hide_avatar", "private_hide_stats",
		"show_online_status", "preset", "anonymous_mode", "visibility",
		"blocked", "blocked_by_me",
	}).AddRow("u1", false, false, false, true, "public", true, []byte("{}"), false, false)
	mock.ExpectQuery(privacyBatchSettingsRe).WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg()).WillReturnRows(rows)

	authorID := "u1"
	items := []feedItem{{
		ItemType: "thread",
		ItemID:   "t1",
		AuthorID: &authorID,
		Author:   &feedAuthor{Username: "realname"},
	}}
	out, err := stripFeedAuthorPrivacy(db, "viewer-1", items)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(out) != 1 {
		t.Fatalf("expected 1 item, got %d", len(out))
	}
	if out[0].AuthorID != nil {
		t.Fatalf("anonymous author UUID must be cleared, got %q", *out[0].AuthorID)
	}
	if out[0].Author == nil || out[0].Author.Username != "anon" {
		t.Fatalf("anonymous author must be redacted to anon, got %+v", out[0].Author)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("unfulfilled: %v", err)
	}
}
