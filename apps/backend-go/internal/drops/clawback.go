package drops

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
)

// Clawback operation keys double as the per-user idempotency guard in
// wallet_clawbacks: running the same operation twice skips everyone already
// processed.
const (
	// LegacyQuestDropsOperation revokes drops minted by the retired one-time
	// quests (quest level claims + opened quest chests, ledger type
	// 'quest_reward'). Daily/pass rewards are deliberately untouched.
	LegacyQuestDropsOperation = "legacy_one_time_quest_drops_v1"
	// LegacyGemsOperation revokes all legacy gems. There was no payment
	// provider on production, so every gem in circulation came from the same
	// one-time quest rewards. Gems stay frozen until the optional paid layer
	// returns.
	LegacyGemsOperation = "legacy_all_gems_v1"
)

// ClawbackEntry is the per-user result of one clawback operation.
type ClawbackEntry struct {
	UserID        string `json:"user_id"`
	Username      string `json:"username"`
	Currency      string `json:"currency"`
	BalanceBefore int    `json:"balance_before"`
	Owed          int    `json:"owed"`
	Deducted      int    `json:"deducted"`
	BalanceAfter  int    `json:"balance_after"`
	Debt          int    `json:"debt"`
}

// ClawbackReport summarizes one clawback run (or dry-run).
type ClawbackReport struct {
	OperationKey  string          `json:"operation_key"`
	Currency      string          `json:"currency"`
	DryRun        bool            `json:"dry_run"`
	Entries       []ClawbackEntry `json:"entries"`
	UsersAffected int             `json:"users_affected"`
	TotalOwed     int             `json:"total_owed"`
	TotalDeducted int             `json:"total_deducted"`
	TotalDebt     int             `json:"total_debt"`
}

// RunLegacyClawbacks executes both one-off revocations: quest drops and all
// legacy gems. Idempotent: every user is guarded by (user_id, operation_key).
// Called synchronously at startup before the router is exposed so drops never
// enter (or leave) circulation with quest-minted balances still present.
func RunLegacyClawbacks(ctx context.Context, db *sql.DB) ([]ClawbackReport, error) {
	dropsReport, err := ClawbackQuestDrops(ctx, db, LegacyQuestDropsOperation, false)
	if err != nil {
		return nil, err
	}
	gemsReport, err := ClawbackAllGems(ctx, db, LegacyGemsOperation, false)
	if err != nil {
		return nil, err
	}
	return []ClawbackReport{*dropsReport, *gemsReport}, nil
}

// ClawbackQuestDrops revokes drops whose ledger source is a one-time quest
// reward. Only `type = 'quest_reward'` rows in the drops currency count;
// daily/pass/chest rewards outside the quest catalog stay intact.
func ClawbackQuestDrops(ctx context.Context, db *sql.DB, operationKey string, dryRun bool) (*ClawbackReport, error) {
	if db == nil {
		return nil, errors.New("drops: clawback: nil db")
	}
	if operationKey == "" {
		return nil, errors.New("drops: clawback: empty operation key")
	}
	report := &ClawbackReport{
		OperationKey: operationKey,
		Currency:     "drops",
		DryRun:       dryRun,
		Entries:      []ClawbackEntry{},
	}

	rows, err := db.QueryContext(ctx, `
SELECT u.id::text, COALESCE(u.username, ''), COALESCE(u.drops, 0)::bigint,
       COALESCE(SUM(t.amount), 0)::bigint AS owed
FROM users u
JOIN drops_transactions t
  ON t.user_id = u.id
 AND t.currency = 'drops'
 AND t.type = 'quest_reward'
 AND t.amount > 0
WHERE NOT EXISTS (
  SELECT 1 FROM wallet_clawbacks wc
  WHERE wc.user_id = u.id AND wc.operation_key = $1
)
GROUP BY u.id, u.username, u.drops
HAVING COALESCE(SUM(t.amount), 0) > 0
ORDER BY u.id`, operationKey)
	if err != nil {
		return nil, fmt.Errorf("drops: clawback candidates: %w", err)
	}
	type candidate struct {
		userID   string
		username string
		balance  int
		owed     int
	}
	var candidates []candidate
	for rows.Next() {
		var c candidate
		if err := rows.Scan(&c.userID, &c.username, &c.balance, &c.owed); err != nil {
			rows.Close()
			return nil, fmt.Errorf("drops: clawback scan: %w", err)
		}
		candidates = append(candidates, c)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, fmt.Errorf("drops: clawback rows: %w", err)
	}
	rows.Close()

	for _, c := range candidates {
		entry, applied, err := clawbackQuestUser(ctx, db, operationKey, c.userID, dryRun)
		if err != nil {
			return nil, err
		}
		if !applied {
			continue
		}
		report.Entries = append(report.Entries, entry)
		report.UsersAffected++
		report.TotalOwed += entry.Owed
		report.TotalDeducted += entry.Deducted
		report.TotalDebt += entry.Debt
	}
	return report, nil
}

func clawbackQuestUser(ctx context.Context, db *sql.DB, operationKey, userID string, dryRun bool) (ClawbackEntry, bool, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: clawback begin: %w", err)
	}
	defer tx.Rollback()

	var username string
	var balance int
	err = tx.QueryRowContext(ctx,
		"SELECT COALESCE(username, ''), COALESCE(drops, 0) FROM users WHERE id = $1 FOR UPDATE",
		userID).Scan(&username, &balance)
	if errors.Is(err, sql.ErrNoRows) {
		return ClawbackEntry{}, false, nil
	}
	if err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: clawback lock user: %w", err)
	}

	var exists bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS (SELECT 1 FROM wallet_clawbacks WHERE user_id = $1 AND operation_key = $2)",
		userID, operationKey).Scan(&exists); err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: clawback check: %w", err)
	}
	if exists {
		return ClawbackEntry{}, false, nil
	}

	// Recompute from the ledger inside the transaction: the candidate list is
	// only a hint, the ledger is the source of truth.
	var owed int
	if err := tx.QueryRowContext(ctx, `
SELECT COALESCE(SUM(amount), 0)
FROM drops_transactions
WHERE user_id = $1 AND currency = 'drops' AND type = 'quest_reward' AND amount > 0`,
		userID).Scan(&owed); err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: clawback owed: %w", err)
	}
	if owed <= 0 {
		return ClawbackEntry{}, false, nil
	}

	deducted := owed
	if balance < deducted {
		deducted = balance
	}
	debt := owed - deducted
	after := balance - deducted
	entry := ClawbackEntry{
		UserID:        userID,
		Username:      username,
		Currency:      "drops",
		BalanceBefore: balance,
		Owed:          owed,
		Deducted:      deducted,
		BalanceAfter:  after,
		Debt:          debt,
	}
	if dryRun {
		return entry, true, nil
	}

	if deducted > 0 {
		if _, err := tx.ExecContext(ctx, "UPDATE users SET drops = $2 WHERE id = $1", userID, after); err != nil {
			return ClawbackEntry{}, false, fmt.Errorf("drops: clawback update: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
INSERT INTO drops_transactions (user_id, currency, type, amount, balance_after, reference_type, description)
VALUES ($1, 'drops', 'quest_clawback', $2, $3, 'clawback', $4)`,
			userID, -deducted, after, "Списание наград за одноразовые квесты"); err != nil {
			return ClawbackEntry{}, false, fmt.Errorf("drops: clawback ledger: %w", err)
		}
	}
	res, err := tx.ExecContext(ctx, `
INSERT INTO wallet_clawbacks (user_id, operation_key, currency, owed, amount, debt, balance_before, balance_after)
VALUES ($1, $2, 'drops', $3, $4, $5, $6, $7)
ON CONFLICT (user_id, operation_key) DO NOTHING`,
		userID, operationKey, owed, deducted, debt, balance, after)
	if err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: clawback audit: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ClawbackEntry{}, false, nil
	}
	if err := tx.Commit(); err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: clawback commit: %w", err)
	}
	return entry, true, nil
}

// ClawbackAllGems revokes every legacy gem balance. No payment provider ever
// credited real gems in production, so all of them came from retired one-time
// quests. Old gem ledger rows stay for audit; a negative gem_clawback row and
// a zeroed users.gems balance record the revocation.
func ClawbackAllGems(ctx context.Context, db *sql.DB, operationKey string, dryRun bool) (*ClawbackReport, error) {
	if db == nil {
		return nil, errors.New("drops: clawback: nil db")
	}
	if operationKey == "" {
		return nil, errors.New("drops: clawback: empty operation key")
	}
	report := &ClawbackReport{
		OperationKey: operationKey,
		Currency:     "gems",
		DryRun:       dryRun,
		Entries:      []ClawbackEntry{},
	}

	rows, err := db.QueryContext(ctx, `
SELECT u.id::text, COALESCE(u.username, ''), COALESCE(u.gems, 0)::bigint
FROM users u
WHERE COALESCE(u.gems, 0) > 0
  AND NOT EXISTS (
    SELECT 1 FROM wallet_clawbacks wc
    WHERE wc.user_id = u.id AND wc.operation_key = $1
  )
ORDER BY u.id`, operationKey)
	if err != nil {
		return nil, fmt.Errorf("drops: gems clawback candidates: %w", err)
	}
	type candidate struct {
		userID   string
		username string
		balance  int
	}
	var candidates []candidate
	for rows.Next() {
		var c candidate
		if err := rows.Scan(&c.userID, &c.username, &c.balance); err != nil {
			rows.Close()
			return nil, fmt.Errorf("drops: gems clawback scan: %w", err)
		}
		candidates = append(candidates, c)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, fmt.Errorf("drops: gems clawback rows: %w", err)
	}
	rows.Close()

	for _, c := range candidates {
		entry, applied, err := clawbackGemsUser(ctx, db, operationKey, c.userID, dryRun)
		if err != nil {
			return nil, err
		}
		if !applied {
			continue
		}
		report.Entries = append(report.Entries, entry)
		report.UsersAffected++
		report.TotalOwed += entry.Owed
		report.TotalDeducted += entry.Deducted
		report.TotalDebt += entry.Debt
	}
	return report, nil
}

func clawbackGemsUser(ctx context.Context, db *sql.DB, operationKey, userID string, dryRun bool) (ClawbackEntry, bool, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: gems clawback begin: %w", err)
	}
	defer tx.Rollback()

	var username string
	var balance int
	err = tx.QueryRowContext(ctx,
		"SELECT COALESCE(username, ''), COALESCE(gems, 0) FROM users WHERE id = $1 FOR UPDATE",
		userID).Scan(&username, &balance)
	if errors.Is(err, sql.ErrNoRows) {
		return ClawbackEntry{}, false, nil
	}
	if err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: gems clawback lock user: %w", err)
	}
	if balance <= 0 {
		return ClawbackEntry{}, false, nil
	}

	var exists bool
	if err := tx.QueryRowContext(ctx,
		"SELECT EXISTS (SELECT 1 FROM wallet_clawbacks WHERE user_id = $1 AND operation_key = $2)",
		userID, operationKey).Scan(&exists); err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: gems clawback check: %w", err)
	}
	if exists {
		return ClawbackEntry{}, false, nil
	}

	entry := ClawbackEntry{
		UserID:        userID,
		Username:      username,
		Currency:      "gems",
		BalanceBefore: balance,
		Owed:          balance,
		Deducted:      balance,
		BalanceAfter:  0,
	}
	if dryRun {
		return entry, true, nil
	}

	if _, err := tx.ExecContext(ctx, "UPDATE users SET gems = 0 WHERE id = $1", userID); err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: gems clawback update: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
INSERT INTO drops_transactions (user_id, currency, type, amount, balance_after, reference_type, description)
VALUES ($1, 'gems', 'gem_clawback', $2, 0, 'clawback', $3)`,
		userID, -balance, "Списание гемов (платный слой заморожен)"); err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: gems clawback ledger: %w", err)
	}
	res, err := tx.ExecContext(ctx, `
INSERT INTO wallet_clawbacks (user_id, operation_key, currency, owed, amount, debt, balance_before, balance_after)
VALUES ($1, $2, 'gems', $3, $4, 0, $3, 0)
ON CONFLICT (user_id, operation_key) DO NOTHING`,
		userID, operationKey, balance, balance)
	if err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: gems clawback audit: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ClawbackEntry{}, false, nil
	}
	if err := tx.Commit(); err != nil {
		return ClawbackEntry{}, false, fmt.Errorf("drops: gems clawback commit: %w", err)
	}
	return entry, true, nil
}

// LogClawbackReports writes a compact startup log line for each report.
func LogClawbackReports(reports []ClawbackReport) {
	for _, r := range reports {
		if r.UsersAffected == 0 {
			log.Printf("[wallet-clawback] %s (%s): nothing to revoke", r.OperationKey, r.Currency)
			continue
		}
		log.Printf("[wallet-clawback] %s (%s): %d user(s), owed=%d deducted=%d debt=%d",
			r.OperationKey, r.Currency, r.UsersAffected, r.TotalOwed, r.TotalDeducted, r.TotalDebt)
	}
}
