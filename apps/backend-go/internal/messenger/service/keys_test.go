package service

import (
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

func TestPutDeviceKeyValidation(t *testing.T) {
	db, _, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := PutDeviceKey(db, "u1", " ", "key", ""); err == nil {
		t.Fatal("blank device id must fail")
	}
	if _, err := PutDeviceKey(db, "u1", "dev 1", "key", ""); err == nil {
		t.Fatal("device id with whitespace must fail")
	}
}

func TestSaveNotesKeyValidation(t *testing.T) {
	db, _, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := SaveNotesKey(db, "u1", "plain"); err == nil {
		t.Fatal("missing marker must fail")
	}
	if _, err := SaveNotesKey(db, "u1", NotesKeyMarker+strings.Repeat("A", MaxNotesKeyLen)); err == nil {
		t.Fatal("oversized payload must fail")
	}
}

func TestPutDeviceKeyUpsert(t *testing.T) {
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mock.ExpectQuery(`INSERT INTO messenger_device_keys`).
		WithArgs("u1", "dev1", "pubkey", "p256-aesgcm").
		WillReturnRows(sqlmock.NewRows([]string{"updated_at"}).AddRow("2026-01-01T00:00:00Z"))
	key, err := PutDeviceKey(db, "u1", " dev1 ", " pubkey ", "")
	if err != nil {
		t.Fatal(err)
	}
	if key.DeviceID != "dev1" || key.Alg != "p256-aesgcm" || key.UpdatedAt == "" {
		t.Fatalf("unexpected key: %+v", key)
	}
	if err := mock.ExpectationsWereMet(); err != nil {
		t.Fatal(err)
	}
}
