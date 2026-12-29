// Package policy owns messenger access rules that do not depend on HTTP,
// WebSocket, or storage details: conversation visibility, membership, and the
// 1:1 direct-message write gate (blocks + privacy dm_policy).
package policy

import (
	"database/sql"
)

// Mode values mirror messenger.encryption_mode. Kept here so policy has no
// import cycle back to the handler package.
const (
	ModeServer = "server"
	ModeE2E    = "e2e"
)

// Querier is the minimal read surface needed by policy checks. It is satisfied
// by both *sql.DB and *sql.Tx (and by the messenger request-scoped executor).
type Querier interface {
	QueryRow(query string, args ...interface{}) *sql.Row
}

// Access answers everything a messenger handler needs about a conversation
// for one caller in a single round trip: membership, kind, encryption mode and
// the 1:1 peer (plus whether that peer blocks the caller).
type Access struct {
	ID             string
	IsMember       bool
	IsGroup        bool
	IsNotes        bool
	IsService      bool
	EncryptionMode string
	// OtherUserID is the peer in a 1:1 chat, empty for groups/notes.
	OtherUserID string
	// PeerBlockedMe is true when the 1:1 peer holds a block against the caller.
	// Such a block erases the peer for the caller: no history, no media, no
	// presence, and sends are accepted-but-dropped (never delivered, never
	// stored) so the caller cannot tell a block from a silent chat.
	PeerBlockedMe bool
}

// IsE2E reports whether the conversation stores opaque client ciphertext.
func (a *Access) IsE2E() bool { return a.EncryptionMode == ModeE2E }

// IsOpaque reports whether the server must store + forward content verbatim.
func (a *Access) IsOpaque() bool { return a.IsNotes || a.IsE2E() }

// accessQuery is intentionally explicit about membership instead of relying on
// RLS: deployments connecting as a superuser bypass row security entirely.
const accessQuery = `
	SELECT
		c.id,
		EXISTS(
			SELECT 1 FROM chat_members
			WHERE conversation_id = c.id AND user_id = $2
		) AS is_member,
		COALESCE(c.is_group, false),
		COALESCE(c.is_notes, false),
		COALESCE(c.is_service, false),
		COALESCE(c.encryption_mode, 'server'),
		COALESCE((
			SELECT cm2.user_id::text
			FROM chat_members cm2
			WHERE cm2.conversation_id = c.id AND cm2.user_id <> $2
			LIMIT 1
		), ''),
		COALESCE((
			SELECT EXISTS(
				SELECT 1 FROM user_blocks b
				WHERE b.blocker_id = cm2.user_id AND b.blocked_id = $2
			)
			FROM chat_members cm2
			WHERE cm2.conversation_id = c.id AND cm2.user_id <> $2
			LIMIT 1
		), false)
	FROM chat_conversations c
	WHERE c.id = $1`

// LoadAccess reads the caller's view of a conversation. A conversation the
// caller is not a member of is invisible when RLS is active, so ErrNoRows is
// treated as "not a member" (returns default access, nil error). Any other DB
// error is returned to the caller.
func LoadAccess(db Querier, conversationID, userID string) (*Access, error) {
	access := &Access{ID: conversationID, EncryptionMode: ModeServer}
	err := db.QueryRow(accessQuery, conversationID, userID).Scan(
		&access.ID,
		&access.IsMember,
		&access.IsGroup,
		&access.IsNotes,
		&access.IsService,
		&access.EncryptionMode,
		&access.OtherUserID,
		&access.PeerBlockedMe,
	)
	if err == sql.ErrNoRows {
		return access, nil
	}
	if err != nil {
		return nil, err
	}
	return access, nil
}

// DirectDecision is the result of the 1:1 write gate.
type DirectDecision struct {
	Blocked bool
	Friends bool
	// DMPolicy is the recipient's v2 dm_policy audience ("everyone" |
	// "friends" | "nobody"), with the legacy column as fallback.
	DMPolicy string
}

// CanSendDirect reports whether senderID may write to recipientID, plus a
// human-readable reason when not. It is one query:
//
//   - a block in EITHER direction forbids the message;
//   - the recipient's v2 dm_policy audience decides who may write.
//
// A missing privacy row means the defaults (DM allowed).
func CanSendDirect(db Querier, senderID, recipientID string) (bool, string, error) {
	if senderID == "" || recipientID == "" || senderID == recipientID {
		return false, "Invalid recipient", nil
	}
	var d DirectDecision
	err := db.QueryRow(`
		SELECT
			EXISTS(
				SELECT 1 FROM user_blocks
				WHERE (blocker_id = $1 AND blocked_id = $2)
				   OR (blocker_id = $2 AND blocked_id = $1)
			),
			EXISTS(
				SELECT 1 FROM friendships
				WHERE (user1_id = $1 AND user2_id = $2)
				   OR (user1_id = $2 AND user2_id = $1)
			),
			COALESCE((
				SELECT COALESCE(ps.visibility->>'dm_policy',
					CASE WHEN COALESCE(ps.allow_private_messages, true) THEN 'everyone' ELSE 'friends' END)
				FROM privacy_settings ps WHERE ps.user_id = $2
			), 'everyone')
	`, senderID, recipientID).Scan(&d.Blocked, &d.Friends, &d.DMPolicy)
	if err != nil {
		return false, "", err
	}
	if d.Blocked {
		return false, "Messaging is not available", nil
	}
	switch d.DMPolicy {
	case "nobody":
		return false, "This user does not accept messages", nil
	case "friends":
		if !d.Friends {
			return false, "This user accepts messages from friends only", nil
		}
	}
	return true, "", nil
}
