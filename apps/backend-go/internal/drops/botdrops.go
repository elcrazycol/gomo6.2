package drops

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	// BotPaymentPending etc are the lifecycle states of a bot payment request.
	BotPaymentPending   = "pending"
	BotPaymentPaid      = "paid"
	BotPaymentDeclined  = "declined"
	BotPaymentExpired   = "expired"
	BotPaymentCancelled = "cancelled"

	DefaultBotPaymentTTL   = 10 * time.Minute
	MinBotPaymentTTL       = time.Minute
	MaxBotPaymentTTL       = time.Hour
	MaxBotPaymentAmount    = 1_000_000
	MaxPendingBotPayments  = 5
	MaxBotPaymentNoteRunes = 300
	MaxBotPaymentKeyLen    = 128
)

// BotDropsError is a client-facing bot-drops failure carrying its HTTP status.
type BotDropsError struct {
	Status  int
	Code    string
	Message string
}

func (e *BotDropsError) Error() string { return e.Message }

func botErr(status int, code, message string) error {
	return &BotDropsError{Status: status, Code: code, Message: message}
}

// BotPayment is one user-confirmed payment request from user to bot.
type BotPayment struct {
	ID             string          `json:"id"`
	BotID          string          `json:"bot_id,omitempty"`
	BotUserID      string          `json:"-"`
	ChatID         string          `json:"chat_id"`
	UserID         string          `json:"user_id"`
	Amount         int             `json:"amount"`
	Currency       string          `json:"currency"`
	Description    string          `json:"description"`
	Payload        json.RawMessage `json:"payload,omitempty"`
	Status         string          `json:"status"`
	ExpiresAt      time.Time       `json:"expires_at"`
	CreatedAt      time.Time       `json:"created_at"`
	ResolvedAt     *time.Time      `json:"resolved_at,omitempty"`
	BotUsername    string          `json:"bot_username,omitempty"`
	BotDisplayName string          `json:"bot_display_name,omitempty"`
	BotAvatarURL   string          `json:"bot_avatar_url,omitempty"`
}

// BotPayout is one payout from a bot wallet to a user.
type BotPayout struct {
	ID           string    `json:"id"`
	ChatID       string    `json:"chat_id"`
	UserID       string    `json:"user_id"`
	Amount       int       `json:"amount"`
	Currency     string    `json:"currency"`
	Description  string    `json:"description"`
	BalanceAfter int       `json:"balance_after"`
	CreatedAt    time.Time `json:"created_at"`
}

// BotPaymentResult is returned by a user's confirm call.
type BotPaymentResult struct {
	Payment          BotPayment `json:"payment"`
	Balance          int        `json:"balance"`
	AlreadyProcessed bool       `json:"already_processed,omitempty"`
}

// BotDropsService implements the bot wallet domain over the shared drops
// ledger. Every money-moving operation is atomic, double-entry ledgered and
// idempotent.
type BotDropsService struct {
	db            *sql.DB
	onPayment     func(ctx context.Context, botID string, payment BotPayment)
	balanceNotify func(userIDs ...string)
}

// NewBotDropsService builds the service over the shared database.
func NewBotDropsService(db *sql.DB) *BotDropsService {
	return &BotDropsService{db: db}
}

// SetPaymentNotifier wires a best-effort hook called after a payment changes
// state (paid/declined/expired/cancelled) so the bot can receive an update.
func (s *BotDropsService) SetPaymentNotifier(fn func(ctx context.Context, botID string, payment BotPayment)) {
	s.onPayment = fn
}

// SetBalanceNotifier wires the post-commit balance-change broadcast (profile
// summary/cache invalidation) for every wallet touched by a payment or payout.
func (s *BotDropsService) SetBalanceNotifier(fn func(userIDs ...string)) {
	s.balanceNotify = fn
}

func (s *BotDropsService) notifyBalance(userIDs ...string) {
	if s != nil && s.balanceNotify != nil {
		s.balanceNotify(userIDs...)
	}
}

func (s *BotDropsService) notifyPayment(ctx context.Context, botID string, p BotPayment) {
	if s.onPayment == nil {
		return
	}
	s.onPayment(ctx, botID, p)
}

type queryRower interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

const botPaymentSelect = `
SELECT p.id::text, p.bot_id::text, p.bot_user_id::text, p.payer_user_id::text,
       p.conversation_id::text, p.amount, p.description, COALESCE(p.payload, '{}'::jsonb),
       p.status, p.expires_at, p.created_at, p.resolved_at,
       COALESCE(b.username, ''), COALESCE(u.display_name, ''), COALESCE(u.avatar_url, '')
FROM bot_drops_payments p
JOIN bots b ON b.id = p.bot_id
JOIN users u ON u.id = b.user_id`

func scanBotPayment(row *sql.Row) (*BotPayment, error) {
	var p BotPayment
	var payload []byte
	var resolved sql.NullTime
	if err := row.Scan(
		&p.ID, &p.BotID, &p.BotUserID, &p.UserID, &p.ChatID,
		&p.Amount, &p.Description, &payload, &p.Status,
		&p.ExpiresAt, &p.CreatedAt, &resolved,
		&p.BotUsername, &p.BotDisplayName, &p.BotAvatarURL,
	); err != nil {
		return nil, err
	}
	p.Currency = "drops"
	if len(payload) > 0 {
		p.Payload = json.RawMessage(append([]byte(nil), payload...))
	}
	if resolved.Valid {
		t := resolved.Time
		p.ResolvedAt = &t
	}
	return &p, nil
}

func parseUUIDParam(raw, name string) (string, error) {
	raw = strings.TrimSpace(raw)
	parsed, err := uuid.Parse(raw)
	if err != nil {
		return "", botErr(http.StatusBadRequest, "invalid_"+name, name+" must be a valid UUID")
	}
	return parsed.String(), nil
}

func clampText(s string, maxRunes int) (string, error) {
	s = strings.TrimSpace(s)
	if len([]rune(s)) > maxRunes {
		return "", botErr(http.StatusBadRequest, "description_too_long", fmt.Sprintf("description must be at most %d characters", maxRunes))
	}
	return s, nil
}

// validateBotPaymentAmount checks the amount is within [1, MaxBotPaymentAmount].
func validateBotPaymentAmount(amount int) error {
	if amount < 1 {
		return botErr(http.StatusBadRequest, "invalid_amount", "amount must be at least 1")
	}
	if amount > MaxBotPaymentAmount {
		return botErr(http.StatusBadRequest, "amount_too_large", fmt.Sprintf("amount must be at most %d", MaxBotPaymentAmount))
	}
	return nil
}

// resolvePrivatePeer returns the human participant of a private 1:1 chat with
// the given bot user. Group / notes / service conversations are rejected.
func resolvePrivatePeer(ctx context.Context, q queryRower, chatID, botUserID string) (userID, username, displayName string, err error) {
	chatID, err = parseUUIDParam(chatID, "chat_id")
	if err != nil {
		return "", "", "", err
	}
	var peerID sql.NullString
	err = q.QueryRowContext(ctx, `
		SELECT peer.user_id::text, COALESCE(u.username, ''), COALESCE(u.display_name, '')
		FROM chat_conversations c
		JOIN chat_members self ON self.conversation_id = c.id AND self.user_id = $2
		JOIN chat_members peer ON peer.conversation_id = c.id AND peer.user_id <> $2
		JOIN users u ON u.id = peer.user_id
		WHERE c.id = $1
		  AND COALESCE(c.is_group, false) = false
		  AND COALESCE(c.is_notes, false) = false
		  AND COALESCE(c.is_service, false) = false
		LIMIT 1
	`, chatID, botUserID).Scan(&peerID, &username, &displayName)
	if errors.Is(err, sql.ErrNoRows) || !peerID.Valid {
		return "", "", "", botErr(http.StatusBadRequest, "chat_not_found", "chat not found or bot is not a member")
	}
	if err != nil {
		return "", "", "", err
	}
	return peerID.String, username, displayName, nil
}

// CreatePayment creates a pending payment request from the chat's human user
// to the bot. The user must explicitly confirm it before any drops move.
func (s *BotDropsService) CreatePayment(
	ctx context.Context,
	botID, botUserID, botUsername string,
	chatID string,
	amount int,
	description string,
	payload json.RawMessage,
	idempotencyKey string,
	expiresIn int,
) (*BotPayment, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("drops: bot payments: nil db")
	}
	if err := validateBotPaymentAmount(amount); err != nil {
		return nil, err
	}
	desc, err := clampText(description, MaxBotPaymentNoteRunes)
	if err != nil {
		return nil, err
	}
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if len(idempotencyKey) > MaxBotPaymentKeyLen {
		return nil, botErr(http.StatusBadRequest, "invalid_idempotency_key", "idempotency_key is too long")
	}
	if len(payload) == 0 {
		payload = json.RawMessage(`{}`)
	}
	if !json.Valid(payload) {
		return nil, botErr(http.StatusBadRequest, "invalid_payload", "payload must be valid JSON")
	}
	if len(payload) > 4096 {
		return nil, botErr(http.StatusBadRequest, "payload_too_large", "payload must be at most 4096 bytes")
	}
	ttl := DefaultBotPaymentTTL
	if expiresIn > 0 {
		ttl = time.Duration(expiresIn) * time.Second
		if ttl < MinBotPaymentTTL {
			ttl = MinBotPaymentTTL
		}
		if ttl > MaxBotPaymentTTL {
			ttl = MaxBotPaymentTTL
		}
	}
	chatID, err = parseUUIDParam(chatID, "chat_id")
	if err != nil {
		return nil, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("drops: bot payment begin: %w", err)
	}
	defer tx.Rollback()

	if idempotencyKey != "" {
		if _, err := tx.ExecContext(ctx,
			"SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
			"botdrops:create:"+botID+":"+idempotencyKey); err != nil {
			return nil, fmt.Errorf("drops: bot payment lock: %w", err)
		}
	}

	payerID, _, _, err := resolvePrivatePeer(ctx, tx, chatID, botUserID)
	if err != nil {
		return nil, err
	}
	// Serialize concurrent creates for the same bot+payer so the pending cap
	// cannot be bypassed by parallel requests.
	if _, err := tx.ExecContext(ctx,
		"SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
		"botdrops:pending:"+botID+":"+payerID); err != nil {
		return nil, fmt.Errorf("drops: bot payment pending lock: %w", err)
	}

	if idempotencyKey != "" {
		existing, err := scanBotPayment(tx.QueryRowContext(ctx, botPaymentSelect+`
			WHERE p.bot_id = $1 AND p.idempotency_key = $2`, botID, idempotencyKey))
		if err == nil {
			if existing.Amount != amount || existing.ChatID != chatID || existing.UserID != payerID {
				return nil, botErr(http.StatusConflict, "idempotency_conflict", "idempotency_key was already used with different parameters")
			}
			return existing, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("drops: bot payment idempotency lookup: %w", err)
		}
	}

	// Lazily expire this user's stale pending requests, then enforce the cap.
	if _, err := tx.ExecContext(ctx, `
		UPDATE bot_drops_payments
		SET status = 'expired', resolved_at = NOW()
		WHERE bot_id = $1 AND payer_user_id = $2 AND status = 'pending' AND expires_at <= NOW()`,
		botID, payerID); err != nil {
		return nil, fmt.Errorf("drops: bot payment expire stale: %w", err)
	}
	var pending int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*)::int FROM bot_drops_payments
		WHERE bot_id = $1 AND payer_user_id = $2 AND status = 'pending' AND expires_at > NOW()`,
		botID, payerID).Scan(&pending); err != nil {
		return nil, fmt.Errorf("drops: bot payment pending count: %w", err)
	}
	if pending >= MaxPendingBotPayments {
		return nil, botErr(http.StatusTooManyRequests, "too_many_pending_payments", "too many pending payment requests for this chat")
	}

	var paymentID string
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO bot_drops_payments
			(bot_id, bot_user_id, payer_user_id, conversation_id, amount, description, payload, status, idempotency_key, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'pending', $8, NOW() + ($9 * INTERVAL '1 second'))
		RETURNING id::text`,
		botID, botUserID, payerID, chatID, amount, desc, string(payload), idempotencyKey, int64(ttl.Seconds())).Scan(&paymentID); err != nil {
		return nil, fmt.Errorf("drops: bot payment insert: %w", err)
	}
	payment, err := scanBotPayment(tx.QueryRowContext(ctx, botPaymentSelect+` WHERE p.id = $1`, paymentID))
	if err != nil {
		return nil, fmt.Errorf("drops: bot payment read: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("drops: bot payment commit: %w", err)
	}
	_ = botUsername
	return payment, nil
}

// GetPaymentForBot returns one payment owned by the bot, expiring it lazily.
func (s *BotDropsService) GetPaymentForBot(ctx context.Context, botID, paymentID string) (*BotPayment, error) {
	paymentID, err := parseUUIDParam(paymentID, "payment_id")
	if err != nil {
		return nil, err
	}
	if _, err := s.db.ExecContext(ctx, `
		UPDATE bot_drops_payments SET status = 'expired', resolved_at = NOW()
		WHERE id = $1 AND bot_id = $2 AND status = 'pending' AND expires_at <= NOW()`, paymentID, botID); err != nil {
		return nil, fmt.Errorf("drops: bot payment expire: %w", err)
	}
	payment, err := scanBotPayment(s.db.QueryRowContext(ctx, botPaymentSelect+` WHERE p.id = $1 AND p.bot_id = $2`, paymentID, botID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, botErr(http.StatusNotFound, "payment_not_found", "payment not found")
	}
	if err != nil {
		return nil, fmt.Errorf("drops: bot payment read: %w", err)
	}
	return payment, nil
}

// GetPaymentForUser returns a payment the authenticated user is asked to pay.
// Unrelated users get 404 (no request enumeration).
func (s *BotDropsService) GetPaymentForUser(ctx context.Context, userID, paymentID string) (*BotPayment, error) {
	paymentID, err := parseUUIDParam(paymentID, "payment_id")
	if err != nil {
		return nil, err
	}
	if _, err := s.db.ExecContext(ctx, `
		UPDATE bot_drops_payments SET status = 'expired', resolved_at = NOW()
		WHERE id = $1 AND payer_user_id = $2 AND status = 'pending' AND expires_at <= NOW()`, paymentID, userID); err != nil {
		return nil, fmt.Errorf("drops: bot payment expire: %w", err)
	}
	payment, err := scanBotPayment(s.db.QueryRowContext(ctx, botPaymentSelect+` WHERE p.id = $1 AND p.payer_user_id = $2`, paymentID, userID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, botErr(http.StatusNotFound, "payment_not_found", "payment not found")
	}
	if err != nil {
		return nil, fmt.Errorf("drops: bot payment read: %w", err)
	}
	return payment, nil
}

// CancelPayment cancels a pending payment request on the bot's behalf.
func (s *BotDropsService) CancelPayment(ctx context.Context, botID, paymentID string) (*BotPayment, error) {
	paymentID, err := parseUUIDParam(paymentID, "payment_id")
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("drops: cancel payment begin: %w", err)
	}
	defer tx.Rollback()
	payment, err := scanBotPayment(tx.QueryRowContext(ctx, botPaymentSelect+` WHERE p.id = $1 AND p.bot_id = $2 FOR UPDATE OF p`, paymentID, botID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, botErr(http.StatusNotFound, "payment_not_found", "payment not found")
	}
	if err != nil {
		return nil, fmt.Errorf("drops: cancel payment read: %w", err)
	}
	if payment.Status == BotPaymentPaid {
		return nil, botErr(http.StatusConflict, "payment_already_paid", "payment already paid")
	}
	if payment.Status != BotPaymentPending {
		return payment, nil
	}
	if payment.ExpiresAt.Before(time.Now()) {
		if _, err := tx.ExecContext(ctx, `UPDATE bot_drops_payments SET status = 'expired', resolved_at = NOW() WHERE id = $1`, paymentID); err != nil {
			return nil, fmt.Errorf("drops: cancel expire: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return nil, fmt.Errorf("drops: cancel expire commit: %w", err)
		}
		payment.Status = BotPaymentExpired
		return payment, nil
	}
	if _, err := tx.ExecContext(ctx, `UPDATE bot_drops_payments SET status = 'cancelled', resolved_at = NOW() WHERE id = $1`, paymentID); err != nil {
		return nil, fmt.Errorf("drops: cancel payment update: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("drops: cancel payment commit: %w", err)
	}
	payment.Status = BotPaymentCancelled
	now := time.Now()
	payment.ResolvedAt = &now
	s.notifyPayment(ctx, botID, *payment)
	return payment, nil
}

// ConfirmPayment executes a payment request for the authenticated payer. It is
// idempotent: confirming an already-paid request returns the existing receipt
// and never debits twice.
func (s *BotDropsService) ConfirmPayment(ctx context.Context, userID, paymentID string) (*BotPaymentResult, error) {
	paymentID, err := parseUUIDParam(paymentID, "payment_id")
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("drops: confirm payment begin: %w", err)
	}
	defer tx.Rollback()

	payment, err := scanBotPayment(tx.QueryRowContext(ctx, botPaymentSelect+` WHERE p.id = $1 FOR UPDATE OF p`, paymentID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, botErr(http.StatusNotFound, "payment_not_found", "payment not found")
	}
	if err != nil {
		return nil, fmt.Errorf("drops: confirm payment read: %w", err)
	}
	if payment.UserID != userID {
		return nil, botErr(http.StatusNotFound, "payment_not_found", "payment not found")
	}
	if payment.Status == BotPaymentPaid {
		var balance int
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(drops, 0) FROM users WHERE id = $1`, userID).Scan(&balance); err != nil {
			return nil, fmt.Errorf("drops: confirm payment balance: %w", err)
		}
		return &BotPaymentResult{Payment: *payment, Balance: balance, AlreadyProcessed: true}, nil
	}
	if payment.Status != BotPaymentPending {
		return nil, botErr(http.StatusConflict, "payment_not_pending", "payment is "+payment.Status)
	}
	if !payment.ExpiresAt.After(time.Now()) {
		if _, err := tx.ExecContext(ctx, `UPDATE bot_drops_payments SET status = 'expired', resolved_at = NOW() WHERE id = $1`, paymentID); err != nil {
			return nil, fmt.Errorf("drops: confirm expire: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return nil, fmt.Errorf("drops: confirm expire commit: %w", err)
		}
		payment.Status = BotPaymentExpired
		now := time.Now()
		payment.ResolvedAt = &now
		s.notifyPayment(ctx, payment.BotID, *payment)
		return nil, botErr(http.StatusGone, "payment_expired", "payment request expired")
	}

	// Lock both wallets in deterministic id order.
	type wallet struct {
		id       string
		username string
		balance  int
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT id::text, COALESCE(username, ''), COALESCE(drops, 0)
		FROM users WHERE id IN ($1::uuid, $2::uuid)
		ORDER BY id::text FOR UPDATE`, userID, payment.BotUserID)
	if err != nil {
		return nil, fmt.Errorf("drops: confirm payment lock wallets: %w", err)
	}
	wallets := map[string]wallet{}
	for rows.Next() {
		var w wallet
		if err := rows.Scan(&w.id, &w.username, &w.balance); err != nil {
			rows.Close()
			return nil, fmt.Errorf("drops: confirm payment scan wallet: %w", err)
		}
		wallets[w.id] = w
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, fmt.Errorf("drops: confirm payment wallets: %w", err)
	}
	rows.Close()
	payer, okPayer := wallets[userID]
	botWallet, okBot := wallets[payment.BotUserID]
	if !okPayer || !okBot {
		return nil, fmt.Errorf("drops: confirm payment missing wallet")
	}
	if payer.balance < payment.Amount {
		return nil, botErr(http.StatusBadRequest, "insufficient_drops", "insufficient drops")
	}
	payerAfter := payer.balance - payment.Amount
	botAfter := botWallet.balance + payment.Amount
	if _, err := tx.ExecContext(ctx, `UPDATE users SET drops = $2 WHERE id = $1`, payer.id, payerAfter); err != nil {
		return nil, fmt.Errorf("drops: confirm payment debit: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE users SET drops = $2 WHERE id = $1`, botWallet.id, botAfter); err != nil {
		return nil, fmt.Errorf("drops: confirm payment credit: %w", err)
	}
	payerDesc := "Оплата боту @" + payment.BotUsername
	if payment.Description != "" {
		payerDesc += ": " + payment.Description
	}
	botDesc := "Оплата от @" + payer.username
	if payment.Description != "" {
		botDesc += ": " + payment.Description
	}
	var payerTxID string
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO drops_transactions (user_id, currency, type, amount, balance_after, reference_id, reference_type, description)
		VALUES ($1, 'drops', 'bot_payment', $2, $3, $4::uuid, 'bot_payment', $5)
		RETURNING id::text`,
		payer.id, -payment.Amount, payerAfter, payment.ID, payerDesc).Scan(&payerTxID); err != nil {
		return nil, fmt.Errorf("drops: confirm payment payer ledger: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO drops_transactions (user_id, currency, type, amount, balance_after, reference_id, reference_type, description)
		VALUES ($1, 'drops', 'bot_payment', $2, $3, $4::uuid, 'bot_payment', $5)`,
		botWallet.id, payment.Amount, botAfter, payment.ID, botDesc); err != nil {
		return nil, fmt.Errorf("drops: confirm payment bot ledger: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE bot_drops_payments SET status = 'paid', resolved_at = NOW(), ledger_tx_id = $2::uuid
		WHERE id = $1`, payment.ID, payerTxID); err != nil {
		return nil, fmt.Errorf("drops: confirm payment settle: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("drops: confirm payment commit: %w", err)
	}
	now := time.Now()
	payment.Status = BotPaymentPaid
	payment.ResolvedAt = &now
	s.notifyPayment(ctx, payment.BotID, *payment)
	// Both wallets changed: refresh open profiles/chat info panels for the
	// payer and the bot without waiting for a cache TTL or reload.
	s.notifyBalance(userID, payment.BotUserID)
	return &BotPaymentResult{Payment: *payment, Balance: payerAfter}, nil
}

// DeclinePayment declines a pending request on the payer's behalf.
func (s *BotDropsService) DeclinePayment(ctx context.Context, userID, paymentID string) (*BotPayment, error) {
	paymentID, err := parseUUIDParam(paymentID, "payment_id")
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("drops: decline payment begin: %w", err)
	}
	defer tx.Rollback()
	payment, err := scanBotPayment(tx.QueryRowContext(ctx, botPaymentSelect+` WHERE p.id = $1 FOR UPDATE OF p`, paymentID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, botErr(http.StatusNotFound, "payment_not_found", "payment not found")
	}
	if err != nil {
		return nil, fmt.Errorf("drops: decline payment read: %w", err)
	}
	if payment.UserID != userID {
		return nil, botErr(http.StatusNotFound, "payment_not_found", "payment not found")
	}
	if payment.Status == BotPaymentPaid {
		return nil, botErr(http.StatusConflict, "payment_already_paid", "payment already paid")
	}
	if payment.Status != BotPaymentPending {
		return payment, nil
	}
	if _, err := tx.ExecContext(ctx, `UPDATE bot_drops_payments SET status = 'declined', resolved_at = NOW() WHERE id = $1`, paymentID); err != nil {
		return nil, fmt.Errorf("drops: decline payment update: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("drops: decline payment commit: %w", err)
	}
	now := time.Now()
	payment.Status = BotPaymentDeclined
	payment.ResolvedAt = &now
	s.notifyPayment(ctx, payment.BotID, *payment)
	return payment, nil
}

// Payout transfers drops from the bot wallet to the human participant of the
// bot's private chat. Idempotency key is required; repeats return the original
// payout without moving money again.
func (s *BotDropsService) Payout(ctx context.Context, botID, botUserID, botUsername, chatID string, amount int, description, idempotencyKey string) (*BotPayout, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("drops: bot payout: nil db")
	}
	if err := validateBotPaymentAmount(amount); err != nil {
		return nil, err
	}
	desc, err := clampText(description, MaxBotPaymentNoteRunes)
	if err != nil {
		return nil, err
	}
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if idempotencyKey == "" {
		return nil, botErr(http.StatusBadRequest, "idempotency_key_required", "idempotency_key is required")
	}
	if len(idempotencyKey) > MaxBotPaymentKeyLen {
		return nil, botErr(http.StatusBadRequest, "invalid_idempotency_key", "idempotency_key is too long")
	}
	chatID, err = parseUUIDParam(chatID, "chat_id")
	if err != nil {
		return nil, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("drops: payout begin: %w", err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", "botdrops:payout:"+botID+":"+idempotencyKey); err != nil {
		return nil, fmt.Errorf("drops: payout lock: %w", err)
	}
	recipientID, recipientUsername, _, err := resolvePrivatePeer(ctx, tx, chatID, botUserID)
	if err != nil {
		return nil, err
	}

	var existingID, existingChat, existingRecipient, existingDesc string
	var existingAmount, existingBalance int
	var existingCreated time.Time
	err = tx.QueryRowContext(ctx, `
		SELECT id::text, conversation_id::text, recipient_user_id::text, amount, description, balance_after, created_at
		FROM bot_drops_payouts WHERE bot_id = $1 AND idempotency_key = $2`,
		botID, idempotencyKey).Scan(&existingID, &existingChat, &existingRecipient, &existingAmount, &existingDesc, &existingBalance, &existingCreated)
	if err == nil {
		if existingAmount != amount || existingChat != chatID || existingRecipient != recipientID {
			return nil, botErr(http.StatusConflict, "idempotency_conflict", "idempotency_key was already used with different parameters")
		}
		return &BotPayout{ID: existingID, ChatID: existingChat, UserID: existingRecipient, Amount: existingAmount, Currency: "drops", Description: existingDesc, BalanceAfter: existingBalance, CreatedAt: existingCreated}, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("drops: payout idempotency lookup: %w", err)
	}

	type wallet struct {
		id       string
		username string
		balance  int
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT id::text, COALESCE(username, ''), COALESCE(drops, 0)
		FROM users WHERE id IN ($1::uuid, $2::uuid)
		ORDER BY id::text FOR UPDATE`, botUserID, recipientID)
	if err != nil {
		return nil, fmt.Errorf("drops: payout lock wallets: %w", err)
	}
	wallets := map[string]wallet{}
	for rows.Next() {
		var w wallet
		if err := rows.Scan(&w.id, &w.username, &w.balance); err != nil {
			rows.Close()
			return nil, fmt.Errorf("drops: payout scan wallet: %w", err)
		}
		wallets[w.id] = w
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, fmt.Errorf("drops: payout wallets: %w", err)
	}
	rows.Close()
	botWallet, okBot := wallets[botUserID]
	recipient, okRecipient := wallets[recipientID]
	if !okBot || !okRecipient {
		return nil, fmt.Errorf("drops: payout missing wallet")
	}
	if botWallet.balance < amount {
		return nil, botErr(http.StatusBadRequest, "insufficient_drops", "insufficient drops")
	}
	botAfter := botWallet.balance - amount
	recipientAfter := recipient.balance + amount
	if _, err := tx.ExecContext(ctx, `UPDATE users SET drops = $2 WHERE id = $1`, botUserID, botAfter); err != nil {
		return nil, fmt.Errorf("drops: payout debit: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE users SET drops = $2 WHERE id = $1`, recipientID, recipientAfter); err != nil {
		return nil, fmt.Errorf("drops: payout credit: %w", err)
	}
	payoutID := uuid.NewString()
	botDesc := "Выплата пользователю @" + recipientUsername
	if desc != "" {
		botDesc += ": " + desc
	}
	recipientDesc := "Выплата от бота @" + botUsername
	if desc != "" {
		recipientDesc += ": " + desc
	}
	var botTxID string
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO drops_transactions (user_id, currency, type, amount, balance_after, reference_id, reference_type, description)
		VALUES ($1, 'drops', 'bot_payout', $2, $3, $4::uuid, 'bot_payout', $5)
		RETURNING id::text`,
		botUserID, -amount, botAfter, payoutID, botDesc).Scan(&botTxID); err != nil {
		return nil, fmt.Errorf("drops: payout bot ledger: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO drops_transactions (user_id, currency, type, amount, balance_after, reference_id, reference_type, description)
		VALUES ($1, 'drops', 'bot_payout', $2, $3, $4::uuid, 'bot_payout', $5)`,
		recipientID, amount, recipientAfter, payoutID, recipientDesc); err != nil {
		return nil, fmt.Errorf("drops: payout recipient ledger: %w", err)
	}
	var createdAt time.Time
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO bot_drops_payouts
			(id, bot_id, bot_user_id, recipient_user_id, conversation_id, amount, description, idempotency_key, ledger_tx_id, balance_after)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid, $10)
		RETURNING created_at`,
		payoutID, botID, botUserID, recipientID, chatID, amount, desc, idempotencyKey, botTxID, botAfter).Scan(&createdAt); err != nil {
		return nil, fmt.Errorf("drops: payout insert: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("drops: payout commit: %w", err)
	}
	s.notifyBalance(botUserID, recipientID)
	return &BotPayout{ID: payoutID, ChatID: chatID, UserID: recipientID, Amount: amount, Currency: "drops", Description: desc, BalanceAfter: botAfter, CreatedAt: createdAt}, nil
}

// BotBalance returns the bot wallet balance in drops.
func (s *BotDropsService) BotBalance(ctx context.Context, botUserID string) (int, error) {
	var balance int
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(drops, 0) FROM users WHERE id = $1`, botUserID).Scan(&balance); err != nil {
		return 0, fmt.Errorf("drops: bot balance: %w", err)
	}
	return balance, nil
}

// PaymentBelongsToChat verifies that a payment reference embedded in a bot's
// reply markup belongs to this bot and conversation. It prevents one bot from
// placing another bot's payment button into its own chat.
func (s *BotDropsService) PaymentBelongsToChat(ctx context.Context, botID, chatID, paymentID string) error {
	if _, err := parseUUIDParam(paymentID, "drops_payment_id"); err != nil {
		return err
	}
	chatID, err := parseUUIDParam(chatID, "chat_id")
	if err != nil {
		return err
	}
	var exists bool
	if err := s.db.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM bot_drops_payments
			WHERE id = $1::uuid AND bot_id = $2 AND conversation_id = $3::uuid
		)`, paymentID, botID, chatID).Scan(&exists); err != nil {
		return fmt.Errorf("drops: validate payment reference: %w", err)
	}
	if !exists {
		return botErr(http.StatusBadRequest, "invalid_drops_payment_id", "drops_payment_id does not belong to this bot and chat")
	}
	return nil
}
