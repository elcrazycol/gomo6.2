package moderation

import (
	"context"
	"database/sql"
	"log"
)

// LogContentDelete records in the append-only moderation audit log a deletion
// of a user's content performed by a platform moderator through the ordinary
// content DELETE endpoints (posts / threads). Those endpoints are shared with
// authors deleting their own content, so the handlers call this only when the
// actor is foreign platform staff.
//
// The audit row is best-effort here because the content has already been
// deleted; a logging failure is emitted to the server log rather than turning
// a completed deletion into an error response. All dedicated moderation
// actions write their audit row inside the same transaction (withAudit).
func LogContentDelete(ctx context.Context, db *sql.DB, moderatorID, targetType, targetID string) {
	if db == nil || moderatorID == "" || targetType == "" || targetID == "" {
		return
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO moderation_actions (moderator_id, action, target_type, target_id)
		VALUES ($1, 'delete_content', $2, $3)`,
		moderatorID, targetType, targetID); err != nil {
		log.Printf("[moderation] audit delete_content failed (moderator=%s target=%s:%s): %v",
			moderatorID, targetType, targetID, err)
	}
}
