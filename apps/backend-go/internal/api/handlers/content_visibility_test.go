package handlers

import (
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

func TestCanViewThreadForUser_PrivateBoardHiddenFromNonMember(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mock.ExpectQuery(`SELECT t\.user_id::text, t\.board_id::text, t\.channel_id::text`).
		WithArgs("thread-1").
		WillReturnRows(sqlmock.NewRows([]string{"author_id", "board_id", "channel_id", "visibility", "owner_id"}).
			AddRow("author-1", "board-1", nil, "private", "owner-1"))
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM gomosub_memberships`).
		WithArgs("board-1", "viewer-1").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))

	ok, err := canViewThreadForUser(db, "viewer-1", "thread-1")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if ok {
		t.Fatal("private-board thread must not be visible to a non-member")
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("unfulfilled: %v", err)
	}
}

func TestCanViewThreadForUser_PrivateBoardVisibleToMember(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mock.ExpectQuery(`SELECT t\.user_id::text, t\.board_id::text, t\.channel_id::text`).
		WithArgs("thread-1").
		WillReturnRows(sqlmock.NewRows([]string{"author_id", "board_id", "channel_id", "visibility", "owner_id"}).
			AddRow("author-1", "board-1", nil, "private", "owner-1"))
	mock.ExpectQuery(`SELECT EXISTS\(SELECT 1 FROM gomosub_memberships`).
		WithArgs("board-1", "viewer-1").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	expectPrivacyBatch(mock, privacyBatchRow{id: "author-1"})

	ok, err := canViewThreadForUser(db, "viewer-1", "thread-1")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !ok {
		t.Fatal("private-board thread must be visible to a member")
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Errorf("unfulfilled: %v", err)
	}
}
