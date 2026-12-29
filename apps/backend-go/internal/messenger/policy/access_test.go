package policy

import (
	"database/sql"
	"errors"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

func TestAccessKindHelpers(t *testing.T) {
	e2e := &Access{EncryptionMode: ModeE2E}
	if !e2e.IsE2E() || !e2e.IsOpaque() {
		t.Fatal("e2e access must be E2E + opaque")
	}
	notes := &Access{IsNotes: true, EncryptionMode: ModeServer}
	if notes.IsE2E() || !notes.IsOpaque() {
		t.Fatal("notes access must be opaque but not E2E")
	}
	plain := &Access{EncryptionMode: ModeServer}
	if plain.IsE2E() || plain.IsOpaque() {
		t.Fatal("server access must not be opaque")
	}
}

func TestLoadAccess_NotFoundIsNonMemberNotError(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mock.ExpectQuery(`SELECT\s+c\.id,\s+EXISTS\(`).
		WithArgs("conv-1", "user-1").
		WillReturnError(sql.ErrNoRows)

	access, err := LoadAccess(db, "conv-1", "user-1")
	if err != nil {
		t.Fatalf("ErrNoRows must map to a non-member access, got %v", err)
	}
	if access.IsMember || access.ID != "conv-1" || access.EncryptionMode != ModeServer {
		t.Fatalf("unexpected default access: %+v", access)
	}
}

func TestLoadAccess_ReturnsConversationDetails(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mock.ExpectQuery(`SELECT\s+c\.id,\s+EXISTS\(`).
		WithArgs("conv-1", "user-1").
		WillReturnRows(sqlmock.NewRows([]string{
			"id", "is_member", "is_group", "is_notes", "is_service",
			"encryption_mode", "other_user_id", "peer_blocked_me",
		}).AddRow("conv-1", true, false, false, false, "e2e", "user-2", false))

	access, err := LoadAccess(db, "conv-1", "user-1")
	if err != nil {
		t.Fatal(err)
	}
	if !access.IsMember || access.OtherUserID != "user-2" || !access.IsE2E() {
		t.Fatalf("unexpected access: %+v", access)
	}
}

func TestLoadAccess_DBErrorPropagates(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	boom := errors.New("boom")
	mock.ExpectQuery(`SELECT\s+c\.id,\s+EXISTS\(`).
		WithArgs("conv-1", "user-1").
		WillReturnError(boom)

	if _, err := LoadAccess(db, "conv-1", "user-1"); !errors.Is(err, boom) {
		t.Fatalf("expected DB error, got %v", err)
	}
}

func expectDirect(mock sqlmock.Sqlmock, sender, recipient string, blocked, friends bool, policy string) {
	mock.ExpectQuery(`EXISTS\(\s+SELECT 1 FROM user_blocks`).
		WithArgs(sender, recipient).
		WillReturnRows(sqlmock.NewRows([]string{"blocked", "friends", "dm_policy"}).
			AddRow(blocked, friends, policy))
}

func TestCanSendDirect_Matrix(t *testing.T) {
	cases := []struct {
		name      string
		sender    string
		recipient string
		blocked   bool
		friends   bool
		policy    string
		wantOK    bool
		wantQuery bool
	}{
		{name: "self", sender: "u1", recipient: "u1", wantOK: false},
		{name: "empty recipient", sender: "u1", recipient: "", wantOK: false},
		{name: "blocked either way", sender: "u1", recipient: "u2", blocked: true, policy: "everyone", wantOK: false, wantQuery: true},
		{name: "nobody policy", sender: "u1", recipient: "u2", policy: "nobody", wantOK: false, wantQuery: true},
		{name: "friends only non-friend", sender: "u1", recipient: "u2", policy: "friends", wantOK: false, wantQuery: true},
		{name: "friends only friend", sender: "u1", recipient: "u2", friends: true, policy: "friends", wantOK: true, wantQuery: true},
		{name: "everyone", sender: "u1", recipient: "u2", policy: "everyone", wantOK: true, wantQuery: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db, mock, err := sqlmock.New()
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			if tc.wantQuery {
				expectDirect(mock, tc.sender, tc.recipient, tc.blocked, tc.friends, tc.policy)
			}
			got, _, err := CanSendDirect(db, tc.sender, tc.recipient)
			if err != nil {
				t.Fatal(err)
			}
			if got != tc.wantOK {
				t.Fatalf("CanSendDirect = %v, want %v", got, tc.wantOK)
			}
			if err := mock.ExpectationsWereMet(); err != nil {
				t.Fatal(err)
			}
		})
	}
}
