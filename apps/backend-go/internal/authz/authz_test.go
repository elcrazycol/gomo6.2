package authz

import (
	"context"
	"errors"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

func TestIsModerator_True(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	mock.ExpectQuery(`SELECT EXISTS \(SELECT 1 FROM user_roles WHERE user_id = \$1 AND role IN \('moderator', 'admin'\)\)`).
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	got, err := IsModerator(context.Background(), db, "u1")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !got {
		t.Fatal("expected true")
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

func TestIsAdmin_True(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	mock.ExpectQuery(`SELECT EXISTS \(SELECT 1 FROM user_roles WHERE user_id = \$1 AND role = 'admin'\)`).
		WithArgs("u2").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	got, err := IsAdmin(context.Background(), db, "u2")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !got {
		t.Fatal("expected true")
	}
}

func TestRoleChecks_FailClosed(t *testing.T) {
	// nil DB and empty user id must not query and must report "no role".
	if ok, err := IsModerator(context.Background(), nil, "u1"); ok || err != nil {
		t.Fatalf("nil db: got (%v, %v), want (false, nil)", ok, err)
	}
	if ok, err := IsAdmin(context.Background(), nil, "u1"); ok || err != nil {
		t.Fatalf("nil db: got (%v, %v), want (false, nil)", ok, err)
	}

	db, _, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	if ok, err := IsModerator(context.Background(), db, ""); ok || err != nil {
		t.Fatalf("empty user id: got (%v, %v), want (false, nil)", ok, err)
	}
}

func TestRoleChecks_QueryErrorFailsClosed(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	mock.ExpectQuery(`SELECT EXISTS`).WillReturnError(errors.New("db down"))

	ok, err := IsAdmin(context.Background(), db, "u1")
	if err == nil {
		t.Fatal("expected an error")
	}
	if ok {
		t.Fatal("must fail closed on query error")
	}
}

func TestIsStaff_ChecksAllStaffRoles(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()

	mock.ExpectQuery(`(?s)SELECT EXISTS \(\s*SELECT 1 FROM users u\s+WHERE u\.id = \$1.*u\.is_service.*user_roles r.*role IN \('helper', 'moderator', 'curator', 'developer', 'admin'\)`).
		WithArgs("u3").
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))

	got, err := IsStaff(context.Background(), db, "u3")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !got {
		t.Fatal("expected staff=true")
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}

func TestIsStaffRole(t *testing.T) {
	for _, role := range []string{RoleHelper, RoleModerator, RoleCurator, RoleDeveloper, RoleAdmin} {
		if !IsStaffRole(role) {
			t.Fatalf("role %q must be staff", role)
		}
	}
	for _, role := range []string{RoleUser, "", "moder", "superadmin"} {
		if IsStaffRole(role) {
			t.Fatalf("role %q must not be staff", role)
		}
	}
}

func TestRoleSet_TicketGates(t *testing.T) {
	dev := RoleSet{Developer: true}
	if !dev.CanAccessBugTickets() || !dev.CanAccessAdminTickets() || !dev.CanReopenTickets() {
		t.Fatal("developer must access both ticket kinds and reopen")
	}
	if dev.CanReadModeration() || dev.CanModerate() {
		t.Fatal("developer must not gain content-moderation powers")
	}
	mod := RoleSet{Moderator: true}
	if mod.CanAccessBugTickets() {
		t.Fatal("moderator must not access bug tickets")
	}
	if !mod.CanAccessAdminTickets() {
		t.Fatal("moderator must access admin tickets")
	}
	if mod.CanReopenTickets() {
		t.Fatal("moderator must not reopen closed tickets")
	}
	cur := RoleSet{Curator: true}
	if !cur.CanAccessAdminTickets() || cur.CanAccessBugTickets() {
		t.Fatal("curator only handles admin tickets")
	}
	helper := RoleSet{Helper: true}
	if helper.CanAccessAdminTickets() || helper.CanAccessBugTickets() || !helper.CanReadModeration() {
		t.Fatal("helper reads moderation but has no ticket access")
	}
	admin := RoleSet{Admin: true}
	if !admin.CanAccessBugTickets() || !admin.CanAccessAdminTickets() || !admin.CanReopenTickets() {
		t.Fatal("admin must access and reopen all tickets")
	}
}

func TestLoadRoles(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	defer db.Close()
	mock.ExpectQuery(`SELECT role FROM user_roles WHERE user_id = \$1`).
		WithArgs("u9").
		WillReturnRows(sqlmock.NewRows([]string{"role"}).AddRow("developer").AddRow("admin"))
	rs, err := LoadRoles(context.Background(), db, "u9")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !rs.Developer || !rs.Admin || !rs.IsStaff() {
		t.Fatalf("unexpected roles: %+v", rs)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}
