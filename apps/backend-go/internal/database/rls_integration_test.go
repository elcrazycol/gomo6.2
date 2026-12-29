//go:build integration

package database

import (
	"database/sql"
	"os"
	"strings"
	"testing"

	"github.com/lib/pq"
)

func integrationURL(t *testing.T) string {
	t.Helper()
	url := strings.TrimSpace(os.Getenv("DATABASE_URL_TEST"))
	if url == "" {
		url = strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	}
	if url == "" {
		t.Skip("DATABASE_URL_TEST / TEST_DATABASE_URL is not set")
	}
	return url
}

// TestMessengerRLSRequiresNonSuperuserRole verifies the deployed app role is
// actually constrained by RLS and every messenger table has ENABLE + FORCE
// ROW LEVEL SECURITY with at least one policy, then exercises RLS on a temp
// table under that same role.
func TestMessengerRLSRequiresNonSuperuserRole(t *testing.T) {
	db, err := sql.Open("postgres", integrationURL(t))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Ping(); err != nil {
		t.Fatal(err)
	}

	posture, err := CheckRLSPosture(db)
	if err != nil {
		t.Fatal(err)
	}
	if !posture.RowSecurity {
		t.Fatalf("integration DB role %q bypasses RLS (superuser=%v bypassrls=%v); "+
			"run scripts/setup-db-role.sh and use the gomo6_app URL for DATABASE_URL_TEST",
			posture.Role, posture.Superuser, posture.BypassRLS)
	}

	tables := []string{
		"chat_conversations", "chat_members", "chat_messages", "chat_receipts",
		"message_attachments", "message_reactions", "message_voice_listens",
		"chat_pinned_messages", "messenger_device_keys", "messenger_notes_keys",
	}
	rows, err := db.Query(`
		SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
		       (SELECT COUNT(*) FROM pg_policies p
		        WHERE p.schemaname = n.nspname AND p.tablename = c.relname)
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public' AND c.relname = ANY($1)
	`, pq.Array(tables))
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var name string
		var enabled, forced bool
		var policies int
		if err := rows.Scan(&name, &enabled, &forced, &policies); err != nil {
			t.Fatal(err)
		}
		seen[name] = true
		if !enabled || !forced {
			t.Errorf("%s: ENABLE=%v FORCE=%v (both must be true)", name, enabled, forced)
		}
		if policies == 0 {
			t.Errorf("%s: has no RLS policies", name)
		}
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	for _, table := range tables {
		if !seen[table] {
			t.Errorf("table %s not found in public schema", table)
		}
	}

	// Exercise RLS end-to-end under the application role with a temp table.
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	const userA = "11111111-1111-1111-1111-111111111111"
	const userB = "22222222-2222-2222-2222-222222222222"
	stmts := []string{
		`CREATE TEMP TABLE rls_probe (id int primary key, owner uuid not null, note text) ON COMMIT DROP`,
		`ALTER TABLE rls_probe ENABLE ROW LEVEL SECURITY`,
		`ALTER TABLE rls_probe FORCE ROW LEVEL SECURITY`,
		`CREATE POLICY rls_probe_owner ON rls_probe USING (owner = messenger_current_user_id()) WITH CHECK (owner = messenger_current_user_id())`,
	}
	for _, s := range stmts {
		if _, err := tx.Exec(s); err != nil {
			t.Fatalf("%s: %v", s, err)
		}
	}
	if _, err := tx.Exec(`SELECT set_config('app.current_user_id', $1, true)`, userA); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO rls_probe (id, owner, note) VALUES (1, $1, 'a')`, userA); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`SELECT set_config('app.current_user_id', $1, true)`, userB); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO rls_probe (id, owner, note) VALUES (2, $1, 'b')`, userB); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO rls_probe (id, owner, note) VALUES (3, $1, 'b-second')`, userB); err != nil {
		t.Fatal(err)
	}

	var count int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM rls_probe`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("userB must see only its own rows, got %d", count)
	}
	if _, err := tx.Exec(`SELECT set_config('app.current_user_id', $1, true)`, userA); err != nil {
		t.Fatal(err)
	}
	if err := tx.QueryRow(`SELECT COUNT(*) FROM rls_probe`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("userA must see only its own row, got %d", count)
	}
	if _, err := tx.Exec(`UPDATE rls_probe SET note = 'stolen' WHERE id = 2`); err != nil {
		t.Fatalf("cross-user UPDATE should not error, only affect 0 rows: %v", err)
	}
	var stolen int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM rls_probe WHERE note = 'stolen'`).Scan(&stolen); err != nil {
		t.Fatal(err)
	}
	if stolen != 0 {
		t.Fatal("RLS allowed cross-user UPDATE")
	}
}

// TestMessengerRLSRealTables exercises the actual messenger policies under the
// least-privilege role inside one rolled-back transaction: membership-scoped
// SELECT/INSERT, cross-user UPDATE denial, and non-member isolation.
func TestMessengerRLSRealTables(t *testing.T) {
	db, err := sql.Open("postgres", integrationURL(t))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	posture, err := CheckRLSPosture(db)
	if err != nil {
		t.Fatal(err)
	}
	if !posture.RowSecurity {
		t.Skipf("role %q bypasses RLS; set DATABASE_URL_TEST to the gomo6_app URL", posture.Role)
	}

	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()

	const (
		user1 = "aaaaaaaa-0000-0000-0000-000000000001"
		user2 = "aaaaaaaa-0000-0000-0000-000000000002"
		user3 = "aaaaaaaa-0000-0000-0000-000000000003"
	)
	for i, id := range []string{user1, user2, user3} {
		if _, err := tx.Exec(`
			INSERT INTO users (id, username, password_hash, wallet_address)
			VALUES ($1, $2, 'x', $3)
			ON CONFLICT (id) DO NOTHING
		`, id, "rls_user_"+id[len(id)-1:], "w_rls_"+id[len(id)-1:]); err != nil {
			t.Fatalf("insert user %d: %v", i+1, err)
		}
	}

	setUser := func(id string) {
		t.Helper()
		if _, err := tx.Exec(`SELECT set_config('app.current_user_id', $1, true)`, id); err != nil {
			t.Fatal(err)
		}
	}
	setUser(user1)

	var convID string
	if err := tx.QueryRow(`SELECT find_or_create_conversation($1, $2)`, user1, user2).Scan(&convID); err != nil {
		t.Fatalf("find_or_create_conversation: %v", err)
	}
	var msgID string
	if err := tx.QueryRow(`
		INSERT INTO chat_messages (conversation_id, sender_user_id, content, client_id)
		VALUES ($1, $2, 'hello rls', 'rls-c1')
		RETURNING id
	`, convID, user1).Scan(&msgID); err != nil {
		t.Fatalf("sender insert message: %v", err)
	}
	if _, err := tx.Exec(`
		INSERT INTO message_attachments (message_id, url, type, name, size, mime)
		VALUES ($1, $2, 'image', 'a.png', 3, 'image/png')
	`, msgID, user1+"/messenger/a.png"); err != nil {
		t.Fatalf("sender insert attachment: %v", err)
	}

	// Peer can read the message + attachment, but cannot mutate the sender's message.
	setUser(user2)
	var n int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM chat_messages WHERE id = $1`, msgID).Scan(&n); err != nil || n != 1 {
		t.Fatalf("peer must read the message, got %d, err=%v", n, err)
	}
	if err := tx.QueryRow(`SELECT COUNT(*) FROM message_attachments WHERE message_id = $1`, msgID).Scan(&n); err != nil || n != 1 {
		t.Fatalf("peer must read attachment, got %d, err=%v", n, err)
	}
	res, err := tx.Exec(`UPDATE chat_messages SET content = 'hacked' WHERE id = $1`, msgID)
	if err != nil {
		t.Fatalf("peer update should be filtered, not error: %v", err)
	}
	if affected, _ := res.RowsAffected(); affected != 0 {
		t.Fatalf("peer must not update sender's message, affected=%d", affected)
	}

	// Sender can edit own message.
	setUser(user1)
	res, err = tx.Exec(`UPDATE chat_messages SET content = 'edited' WHERE id = $1`, msgID)
	if err != nil {
		t.Fatalf("sender edit: %v", err)
	}
	if affected, _ := res.RowsAffected(); affected != 1 {
		t.Fatalf("sender must edit own message, affected=%d", affected)
	}

	// Peer reaction, receipt upsert, own-member update and pin policies.
	setUser(user2)
	if _, err := tx.Exec(`
		INSERT INTO message_reactions (message_id, conversation_id, user_id, emoji)
		VALUES ($1, $2, $3, '👍')
	`, msgID, convID, user2); err != nil {
		t.Fatalf("peer reaction insert: %v", err)
	}
	if _, err := tx.Exec(`
		INSERT INTO chat_receipts (message_id, user_id, delivered_at, read_at)
		VALUES ($1, $2, NOW(), NOW())
		ON CONFLICT (message_id, user_id) DO UPDATE
		SET read_at = COALESCE(chat_receipts.read_at, NOW())
	`, msgID, user2); err != nil {
		t.Fatalf("peer receipt upsert: %v", err)
	}
	res, err = tx.Exec(`UPDATE chat_members SET unread_count = 0 WHERE conversation_id = $1 AND user_id = $2`, convID, user2)
	if err != nil {
		t.Fatalf("own member update: %v", err)
	}
	if affected, _ := res.RowsAffected(); affected != 1 {
		t.Fatalf("own member update expected 1 row, got %d", affected)
	}
	if _, err := tx.Exec(`INSERT INTO chat_pinned_messages (conversation_id, message_id, pinned_by) VALUES ($1, $2, $3)`, convID, msgID, user2); err != nil {
		t.Fatalf("peer pin insert: %v", err)
	}
	if _, err := tx.Exec(`DELETE FROM chat_pinned_messages WHERE conversation_id = $1 AND message_id = $2`, convID, msgID); err != nil {
		t.Fatalf("peer pin delete: %v", err)
	}
	if _, err := tx.Exec(`DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2`, msgID, user2); err != nil {
		t.Fatalf("peer reaction delete: %v", err)
	}

	// A member of the conversation can recompute the peer's unread counter
	// (DeleteMessage / ClearHistory paths run as the acting member).
	setUser(user1)
	res, err = tx.Exec(`UPDATE chat_members SET unread_count = 7 WHERE conversation_id = $1 AND user_id = $2`, convID, user2)
	if err != nil {
		t.Fatalf("member peer unread update: %v", err)
	}
	if affected, _ := res.RowsAffected(); affected != 1 {
		t.Fatalf("member must update peer membership row in same conversation, affected=%d", affected)
	}

	// Notes key backups are owner-only.
	setUser(user1)
	if _, err := tx.Exec(`INSERT INTO messenger_notes_keys (user_id, payload) VALUES ($1, 'e2ekey1:abc') ON CONFLICT (user_id) DO UPDATE SET payload = EXCLUDED.payload`, user1); err != nil {
		t.Fatalf("notes key upsert: %v", err)
	}
	setUser(user2)
	if err := tx.QueryRow(`SELECT COUNT(*) FROM messenger_notes_keys WHERE user_id = $1`, user1).Scan(&n); err != nil || n != 0 {
		t.Fatalf("other user must not read notes key, got %d, err=%v", n, err)
	}

	// Group creation flow: creator admin can add another member; non-admin cannot.
	setUser(user1)
	var groupID string
	if err := tx.QueryRow(`
		INSERT INTO chat_conversations (is_group, group_name, created_by, encryption_key_version)
		VALUES (true, 'rls group', $1, 2) RETURNING id
	`, user1).Scan(&groupID); err != nil {
		t.Fatalf("group conversation insert: %v", err)
	}
	if _, err := tx.Exec(`INSERT INTO chat_members (conversation_id, user_id, role) VALUES ($1, $2, 'admin')`, groupID, user1); err != nil {
		t.Fatalf("group creator insert: %v", err)
	}
	if _, err := tx.Exec(`INSERT INTO chat_members (conversation_id, user_id, role) VALUES ($1, $2, 'member')`, groupID, user2); err != nil {
		t.Fatalf("group admin add member: %v", err)
	}
	setUser(user2)
	if _, err := tx.Exec(`SAVEPOINT expect_fail`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO chat_members (conversation_id, user_id, role) VALUES ($1, $2, 'member')`, groupID, user3); err == nil {
		t.Fatal("non-admin group member add must be rejected by RLS")
	}
	if _, err := tx.Exec(`ROLLBACK TO SAVEPOINT expect_fail`); err != nil {
		t.Fatal(err)
	}

	// Device public keys are readable by any authenticated user; writes owner-only.
	setUser(user1)
	if _, err := tx.Exec(`INSERT INTO messenger_device_keys (user_id, device_id, public_key, alg) VALUES ($1, 'd1', 'pub', 'p256-aesgcm')`, user1); err != nil {
		t.Fatalf("device key insert: %v", err)
	}
	setUser(user2)
	if err := tx.QueryRow(`SELECT COUNT(*) FROM messenger_device_keys WHERE user_id = $1`, user1).Scan(&n); err != nil || n != 1 {
		t.Fatalf("authenticated peer should read public key, got %d, err=%v", n, err)
	}

	// Non-member sees nothing and cannot insert into the conversation.
	setUser(user3)
	if err := tx.QueryRow(`SELECT COUNT(*) FROM chat_messages WHERE conversation_id = $1`, convID).Scan(&n); err != nil || n != 0 {
		t.Fatalf("non-member must see 0 messages, got %d, err=%v", n, err)
	}
	if _, err := tx.Exec(`
		INSERT INTO chat_messages (conversation_id, sender_user_id, content, client_id)
		VALUES ($1, $2, 'intrusion', 'rls-intrude')
	`, convID, user3); err == nil {
		t.Fatal("non-member INSERT must be rejected by RLS")
	}
}
