package drops

import (
	"database/sql"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
)

func setupClawbackDB(t *testing.T) (*sql.DB, sqlmock.Sqlmock) {
	t.Helper()
	db, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock: %v", err)
	}
	t.Cleanup(func() {
		if err := mock.ExpectationsWereMet(); err != nil {
			t.Errorf("unfulfilled expectations: %v", err)
		}
		db.Close()
	})
	return db, mock
}

func TestClawbackQuestUser_DeductsOnlyQuestDrops(t *testing.T) {
	db, mock := setupClawbackDB(t)

	mock.ExpectBegin()
	mock.ExpectQuery("SELECT COALESCE\\(username, ''\\), COALESCE\\(drops, 0\\) FROM users WHERE id = \\$1 FOR UPDATE").
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"username", "drops"}).AddRow("demo", 100))
	mock.ExpectQuery("SELECT EXISTS \\(SELECT 1 FROM wallet_clawbacks").
		WithArgs("u1", LegacyQuestDropsOperation).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery("SELECT COALESCE\\(SUM\\(amount\\), 0\\)").
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"sum"}).AddRow(40))
	mock.ExpectExec("UPDATE users SET drops = \\$2 WHERE id = \\$1").
		WithArgs("u1", 60).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec("INSERT INTO drops_transactions \\(user_id, currency, type, amount, balance_after, reference_type, description\\)").
		WithArgs("u1", -40, 60, "Списание наград за одноразовые квесты").
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectExec("INSERT INTO wallet_clawbacks").
		WithArgs("u1", LegacyQuestDropsOperation, 40, 40, 0, 100, 60).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	entry, applied, err := clawbackQuestUser(t.Context(), db, LegacyQuestDropsOperation, "u1", false)
	if err != nil {
		t.Fatalf("clawbackQuestUser: %v", err)
	}
	if !applied {
		t.Fatal("expected applied=true")
	}
	if entry.Owed != 40 || entry.Deducted != 40 || entry.Debt != 0 || entry.BalanceAfter != 60 {
		t.Fatalf("unexpected entry: %+v", entry)
	}
}

func TestClawbackQuestUser_DryRunDoesNotWrite(t *testing.T) {
	db, mock := setupClawbackDB(t)

	mock.ExpectBegin()
	mock.ExpectQuery("SELECT COALESCE\\(username, ''\\), COALESCE\\(drops, 0\\) FROM users WHERE id = \\$1 FOR UPDATE").
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"username", "drops"}).AddRow("demo", 100))
	mock.ExpectQuery("SELECT EXISTS \\(SELECT 1 FROM wallet_clawbacks").
		WithArgs("u1", LegacyQuestDropsOperation).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery("SELECT COALESCE\\(SUM\\(amount\\), 0\\)").
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"sum"}).AddRow(40))
	mock.ExpectRollback()

	entry, applied, err := clawbackQuestUser(t.Context(), db, LegacyQuestDropsOperation, "u1", true)
	if err != nil {
		t.Fatalf("dry run: %v", err)
	}
	if !applied || entry.Deducted != 40 || entry.BalanceAfter != 60 {
		t.Fatalf("unexpected dry run entry: %+v applied=%v", entry, applied)
	}
}

func TestClawbackQuestUser_InsufficientBalanceRecordsDebt(t *testing.T) {
	db, mock := setupClawbackDB(t)

	mock.ExpectBegin()
	mock.ExpectQuery("SELECT COALESCE\\(username, ''\\), COALESCE\\(drops, 0\\) FROM users WHERE id = \\$1 FOR UPDATE").
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"username", "drops"}).AddRow("demo", 10))
	mock.ExpectQuery("SELECT EXISTS \\(SELECT 1 FROM wallet_clawbacks").
		WithArgs("u1", LegacyQuestDropsOperation).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectQuery("SELECT COALESCE\\(SUM\\(amount\\), 0\\)").
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"sum"}).AddRow(40))
	mock.ExpectExec("UPDATE users SET drops = \\$2 WHERE id = \\$1").
		WithArgs("u1", 0).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec("INSERT INTO drops_transactions").
		WithArgs("u1", -10, 0, "Списание наград за одноразовые квесты").
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectExec("INSERT INTO wallet_clawbacks").
		WithArgs("u1", LegacyQuestDropsOperation, 40, 10, 30, 10, 0).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	entry, applied, err := clawbackQuestUser(t.Context(), db, LegacyQuestDropsOperation, "u1", false)
	if err != nil {
		t.Fatalf("clawbackQuestUser: %v", err)
	}
	if !applied || entry.Deducted != 10 || entry.Debt != 30 || entry.BalanceAfter != 0 {
		t.Fatalf("unexpected entry: %+v", entry)
	}
}

func TestClawbackQuestUser_AlreadyProcessedSkips(t *testing.T) {
	db, mock := setupClawbackDB(t)

	mock.ExpectBegin()
	mock.ExpectQuery("SELECT COALESCE\\(username, ''\\), COALESCE\\(drops, 0\\) FROM users WHERE id = \\$1 FOR UPDATE").
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"username", "drops"}).AddRow("demo", 100))
	mock.ExpectQuery("SELECT EXISTS \\(SELECT 1 FROM wallet_clawbacks").
		WithArgs("u1", LegacyQuestDropsOperation).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	mock.ExpectRollback()

	_, applied, err := clawbackQuestUser(t.Context(), db, LegacyQuestDropsOperation, "u1", false)
	if err != nil {
		t.Fatalf("clawbackQuestUser: %v", err)
	}
	if applied {
		t.Fatal("already processed user must be skipped")
	}
}

func TestClawbackGemsUser_ZeroesAllGems(t *testing.T) {
	db, mock := setupClawbackDB(t)

	mock.ExpectBegin()
	mock.ExpectQuery("SELECT COALESCE\\(username, ''\\), COALESCE\\(gems, 0\\) FROM users WHERE id = \\$1 FOR UPDATE").
		WithArgs("u1").
		WillReturnRows(sqlmock.NewRows([]string{"username", "gems"}).AddRow("demo", 5))
	mock.ExpectQuery("SELECT EXISTS \\(SELECT 1 FROM wallet_clawbacks").
		WithArgs("u1", LegacyGemsOperation).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	mock.ExpectExec("UPDATE users SET gems = 0 WHERE id = \\$1").
		WithArgs("u1").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec("INSERT INTO drops_transactions \\(user_id, currency, type, amount, balance_after, reference_type, description\\)").
		WithArgs("u1", -5, "Списание гемов (платный слой заморожен)").
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectExec("INSERT INTO wallet_clawbacks").
		WithArgs("u1", LegacyGemsOperation, 5, 5).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	entry, applied, err := clawbackGemsUser(t.Context(), db, LegacyGemsOperation, "u1", false)
	if err != nil {
		t.Fatalf("clawbackGemsUser: %v", err)
	}
	if !applied || entry.Owed != 5 || entry.Deducted != 5 || entry.BalanceAfter != 0 {
		t.Fatalf("unexpected entry: %+v applied=%v", entry, applied)
	}
}
