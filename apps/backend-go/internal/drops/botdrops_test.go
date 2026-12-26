package drops

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
)

func setupBotDrops(t *testing.T) (*BotDropsService, sqlmock.Sqlmock) {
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
	return NewBotDropsService(db), mock
}

const (
	testBotID   = "11111111-1111-1111-1111-111111111111"
	testBotUser = "22222222-2222-2222-2222-222222222222"
	testPayerID = "33333333-3333-3333-3333-333333333333"
	testChatID  = "44444444-4444-4444-4444-444444444444"
	testPayment = "55555555-5555-5555-5555-555555555555"
)

func paymentRow(status string, expires time.Time) *sqlmock.Rows {
	cols := []string{"id", "bot_id", "bot_user_id", "payer", "chat", "amount", "description", "payload", "status", "expires_at", "created_at", "resolved_at", "bot_username", "bot_display", "bot_avatar"}
	var resolved any
	if status != BotPaymentPending {
		now := time.Now()
		resolved = now
	}
	return sqlmock.NewRows(cols).AddRow(testPayment, testBotID, testBotUser, testPayerID, testChatID, 100, "Ставка", []byte(`{"game":"blackjack"}`), status, expires, time.Now(), resolved, "blackjack_bot", "Blackjack", "avatar.png")
}

func expectPeer(mock sqlmock.Sqlmock, userID string) {
	mock.ExpectQuery("FROM chat_conversations c").
		WithArgs(testChatID, testBotUser).
		WillReturnRows(sqlmock.NewRows([]string{"peer_id", "username", "display_name"}).AddRow(userID, "alice", "Alice"))
}

func expectWallets(mock sqlmock.Sqlmock, payerBalance, botBalance int) {
	mock.ExpectQuery("FROM users WHERE id IN").
		WithArgs(testPayerID, testBotUser).
		WillReturnRows(sqlmock.NewRows([]string{"id", "username", "drops"}).
			AddRow(testBotUser, "blackjack_bot", botBalance).
			AddRow(testPayerID, "alice", payerBalance))
}

func TestBotDrops_CreatePayment_CreatesPendingRequest(t *testing.T) {
	svc, mock := setupBotDrops(t)
	exp := time.Now().Add(10 * time.Minute)

	mock.ExpectBegin()
	mock.ExpectExec("SELECT pg_advisory_xact_lock").
		WithArgs("botdrops:create:" + testBotID + ":key-1").
		WillReturnResult(sqlmock.NewResult(0, 0))
	expectPeer(mock, testPayerID)
	mock.ExpectExec("SELECT pg_advisory_xact_lock").
		WithArgs("botdrops:pending:" + testBotID + ":" + testPayerID).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery("FROM bot_drops_payments p").
		WithArgs(testBotID, "key-1").
		WillReturnError(sql.ErrNoRows)
	mock.ExpectExec("UPDATE bot_drops_payments").
		WithArgs(testBotID, testPayerID).
		WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectQuery("SELECT COUNT\\(\\*\\)::int FROM bot_drops_payments").
		WithArgs(testBotID, testPayerID).
		WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(0))
	mock.ExpectQuery("INSERT INTO bot_drops_payments").
		WithArgs(testBotID, testBotUser, testPayerID, testChatID, 100, "Ставка", `{"game":"blackjack"}`, "key-1", int64(600)).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(testPayment))
	mock.ExpectQuery("FROM bot_drops_payments p").
		WithArgs(testPayment).
		WillReturnRows(paymentRow(BotPaymentPending, exp))
	mock.ExpectCommit()

	p, err := svc.CreatePayment(t.Context(), testBotID, testBotUser, "blackjack_bot", testChatID, 100, "Ставка", json.RawMessage(`{"game":"blackjack"}`), "key-1", 600)
	if err != nil {
		t.Fatalf("CreatePayment: %v", err)
	}
	if p.ID != testPayment || p.Status != BotPaymentPending || p.Amount != 100 || p.UserID != testPayerID {
		t.Fatalf("unexpected payment: %+v", p)
	}
}

func TestBotDrops_CreatePayment_Validation(t *testing.T) {
	svc, _ := setupBotDrops(t)
	if _, err := svc.CreatePayment(t.Context(), testBotID, testBotUser, "bot", testChatID, 0, "", nil, "", 0); err == nil {
		t.Fatal("expected invalid amount error")
	}
	var de *BotDropsError
	if _, err := svc.CreatePayment(t.Context(), testBotID, testBotUser, "bot", "nope", 10, "", nil, "", 0); !errors.As(err, &de) || de.Status != http.StatusBadRequest {
		t.Fatalf("expected invalid chat_id error, got %v", err)
	}
}

func TestBotDrops_ConfirmPayment_MovesDropsAtomically(t *testing.T) {
	svc, mock := setupBotDrops(t)
	exp := time.Now().Add(5 * time.Minute)

	mock.ExpectBegin()
	mock.ExpectQuery("FROM bot_drops_payments p").
		WithArgs(testPayment).
		WillReturnRows(paymentRow(BotPaymentPending, exp))
	expectWallets(mock, 250, 40)
	mock.ExpectExec("UPDATE users SET drops").
		WithArgs(testPayerID, 150).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec("UPDATE users SET drops").
		WithArgs(testBotUser, 140).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery("INSERT INTO drops_transactions").
		WithArgs(testPayerID, -100, 150, testPayment, sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow("tx-payer"))
	mock.ExpectExec("INSERT INTO drops_transactions").
		WithArgs(testBotUser, 100, 140, testPayment, sqlmock.AnyArg()).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectExec("UPDATE bot_drops_payments SET status = 'paid'").
		WithArgs(testPayment, "tx-payer").
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	res, err := svc.ConfirmPayment(t.Context(), testPayerID, testPayment)
	if err != nil {
		t.Fatalf("ConfirmPayment: %v", err)
	}
	if res.Balance != 150 || res.Payment.Status != BotPaymentPaid || res.AlreadyProcessed {
		t.Fatalf("unexpected result: %+v", res)
	}
}

func TestBotDrops_ConfirmPayment_IdempotentWhenAlreadyPaid(t *testing.T) {
	svc, mock := setupBotDrops(t)

	mock.ExpectBegin()
	mock.ExpectQuery("FROM bot_drops_payments p").
		WithArgs(testPayment).
		WillReturnRows(paymentRow(BotPaymentPaid, time.Now().Add(-time.Minute)))
	mock.ExpectQuery("SELECT COALESCE\\(drops, 0\\) FROM users").
		WithArgs(testPayerID).
		WillReturnRows(sqlmock.NewRows([]string{"drops"}).AddRow(150))
	mock.ExpectRollback()

	res, err := svc.ConfirmPayment(t.Context(), testPayerID, testPayment)
	if err != nil {
		t.Fatalf("ConfirmPayment: %v", err)
	}
	if !res.AlreadyProcessed || res.Balance != 150 || res.Payment.Status != BotPaymentPaid {
		t.Fatalf("unexpected result: %+v", res)
	}
}

func TestBotDrops_ConfirmPayment_InsufficientDrops(t *testing.T) {
	svc, mock := setupBotDrops(t)

	mock.ExpectBegin()
	mock.ExpectQuery("FROM bot_drops_payments p").
		WithArgs(testPayment).
		WillReturnRows(paymentRow(BotPaymentPending, time.Now().Add(time.Minute)))
	expectWallets(mock, 10, 40)
	mock.ExpectRollback()

	_, err := svc.ConfirmPayment(t.Context(), testPayerID, testPayment)
	var de *BotDropsError
	if !errors.As(err, &de) || de.Code != "insufficient_drops" {
		t.Fatalf("expected insufficient_drops, got %v", err)
	}
}

func TestBotDrops_ConfirmPayment_Expired(t *testing.T) {
	svc, mock := setupBotDrops(t)

	mock.ExpectBegin()
	mock.ExpectQuery("FROM bot_drops_payments p").
		WithArgs(testPayment).
		WillReturnRows(paymentRow(BotPaymentPending, time.Now().Add(-time.Minute)))
	mock.ExpectExec("UPDATE bot_drops_payments SET status = 'expired'").
		WithArgs(testPayment).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()

	_, err := svc.ConfirmPayment(t.Context(), testPayerID, testPayment)
	var de *BotDropsError
	if !errors.As(err, &de) || de.Status != http.StatusGone || de.Code != "payment_expired" {
		t.Fatalf("expected payment_expired, got %v", err)
	}
}

func TestBotDrops_ConfirmPayment_WrongPayerHidden(t *testing.T) {
	svc, mock := setupBotDrops(t)

	mock.ExpectBegin()
	mock.ExpectQuery("FROM bot_drops_payments p").
		WithArgs(testPayment).
		WillReturnRows(paymentRow(BotPaymentPending, time.Now().Add(time.Minute)))
	mock.ExpectRollback()

	_, err := svc.ConfirmPayment(t.Context(), "99999999-9999-9999-9999-999999999999", testPayment)
	var de *BotDropsError
	if !errors.As(err, &de) || de.Status != http.StatusNotFound {
		t.Fatalf("expected 404, got %v", err)
	}
}

func expectPayoutWallets(mock sqlmock.Sqlmock, payerBalance, botBalance int) {
	mock.ExpectQuery("FROM users WHERE id IN").
		WithArgs(testBotUser, testPayerID).
		WillReturnRows(sqlmock.NewRows([]string{"id", "username", "drops"}).
			AddRow(testBotUser, "blackjack_bot", botBalance).
			AddRow(testPayerID, "alice", payerBalance))
}

func TestBotDrops_Payout_MovesDropsAndIsIdempotent(t *testing.T) {
	svc, mock := setupBotDrops(t)
	created := time.Now()

	mock.ExpectBegin()
	mock.ExpectExec("SELECT pg_advisory_xact_lock").
		WithArgs("botdrops:payout:" + testBotID + ":pay-1").
		WillReturnResult(sqlmock.NewResult(0, 0))
	expectPeer(mock, testPayerID)
	mock.ExpectQuery("FROM bot_drops_payouts").
		WithArgs(testBotID, "pay-1").
		WillReturnError(sql.ErrNoRows)
	expectPayoutWallets(mock, 10, 500)
	mock.ExpectExec("UPDATE users SET drops").
		WithArgs(testBotUser, 380).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec("UPDATE users SET drops").
		WithArgs(testPayerID, 130).
		WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectQuery("INSERT INTO drops_transactions").
		WithArgs(testBotUser, -120, 380, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow("tx-bot"))
	mock.ExpectExec("INSERT INTO drops_transactions").
		WithArgs(testPayerID, 120, 130, sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectQuery("INSERT INTO bot_drops_payouts").
		WithArgs(sqlmock.AnyArg(), testBotID, testBotUser, testPayerID, testChatID, 120, "Выигрыш", "pay-1", "tx-bot", 380).
		WillReturnRows(sqlmock.NewRows([]string{"created_at"}).AddRow(created))
	mock.ExpectCommit()

	payout, err := svc.Payout(t.Context(), testBotID, testBotUser, "blackjack_bot", testChatID, 120, "Выигрыш", "pay-1")
	if err != nil {
		t.Fatalf("Payout: %v", err)
	}
	if payout.Amount != 120 || payout.BalanceAfter != 380 || payout.UserID != testPayerID {
		t.Fatalf("unexpected payout: %+v", payout)
	}
}

func TestBotDrops_Payout_RepeatReturnsOriginal(t *testing.T) {
	svc, mock := setupBotDrops(t)
	created := time.Now()

	mock.ExpectBegin()
	mock.ExpectExec("SELECT pg_advisory_xact_lock").
		WithArgs("botdrops:payout:" + testBotID + ":pay-1").
		WillReturnResult(sqlmock.NewResult(0, 0))
	expectPeer(mock, testPayerID)
	mock.ExpectQuery("FROM bot_drops_payouts").
		WithArgs(testBotID, "pay-1").
		WillReturnRows(sqlmock.NewRows([]string{"id", "conversation_id", "recipient_user_id", "amount", "description", "balance_after", "created_at"}).
			AddRow("payout-1", testChatID, testPayerID, 120, "Выигрыш", 380, created))
	mock.ExpectRollback()

	payout, err := svc.Payout(t.Context(), testBotID, testBotUser, "blackjack_bot", testChatID, 120, "Выигрыш", "pay-1")
	if err != nil {
		t.Fatalf("Payout repeat: %v", err)
	}
	if payout.ID != "payout-1" || payout.BalanceAfter != 380 {
		t.Fatalf("unexpected repeat payout: %+v", payout)
	}
}

func TestBotDrops_Payout_RequiresIdempotencyKeyAndBalance(t *testing.T) {
	svc, mock := setupBotDrops(t)
	if _, err := svc.Payout(t.Context(), testBotID, testBotUser, "bot", testChatID, 100, "", ""); err == nil {
		t.Fatal("expected idempotency_key_required")
	}
	mock.ExpectBegin()
	mock.ExpectExec("SELECT pg_advisory_xact_lock").WillReturnResult(sqlmock.NewResult(0, 0))
	expectPeer(mock, testPayerID)
	mock.ExpectQuery("FROM bot_drops_payouts").WithArgs(testBotID, "pay-2").WillReturnError(sql.ErrNoRows)
	expectPayoutWallets(mock, 10, 50)
	mock.ExpectRollback()
	_, err := svc.Payout(t.Context(), testBotID, testBotUser, "bot", testChatID, 100, "", "pay-2")
	var de *BotDropsError
	if !errors.As(err, &de) || de.Code != "insufficient_drops" {
		t.Fatalf("expected insufficient_drops, got %v", err)
	}
}

func TestBotDrops_PaymentBelongsToChat(t *testing.T) {
	svc, mock := setupBotDrops(t)
	mock.ExpectQuery("SELECT EXISTS").
		WithArgs(testPayment, testBotID, testChatID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(true))
	if err := svc.PaymentBelongsToChat(t.Context(), testBotID, testChatID, testPayment); err != nil {
		t.Fatalf("expected valid reference, got %v", err)
	}
	mock.ExpectQuery("SELECT EXISTS").
		WithArgs(testPayment, testBotID, testChatID).
		WillReturnRows(sqlmock.NewRows([]string{"exists"}).AddRow(false))
	var de *BotDropsError
	if err := svc.PaymentBelongsToChat(t.Context(), testBotID, testChatID, testPayment); !errors.As(err, &de) || de.Status != http.StatusBadRequest {
		t.Fatalf("expected invalid reference error, got %v", err)
	}
}
