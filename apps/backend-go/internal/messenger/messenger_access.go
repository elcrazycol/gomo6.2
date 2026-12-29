package messenger

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/messenger/policy"
	"github.com/gomo6/backend/internal/models"
)

// ─── Conversation access ─────────────────────────────────────────────────────
// One query answers everything a messenger handler needs about a conversation:
// whether the caller is a member (the row is only visible to members thanks to
// the chat_conversations RLS policy), its kind (group / notes / service), its
// encryption mode and — for a 1:1 chat — the peer's user id.
//
// Before this helper the hot paths asked three separate questions
// (isMember → isNotesConversation → isE2EConversation), which is three
// round trips per message page and per send. The consolidated shape is one
// round trip and cannot disagree with itself mid-request.

// conversationAccess is the policy package's per-caller conversation view,
// aliased so existing handler code and tests keep the same field/method names.
type conversationAccess = policy.Access

// loadAccess reads the caller's view of a conversation in one query. On a
// database failure the handler response is written and ok=false is returned.
func (h *MessengerHandler) loadAccess(c *gin.Context, conversationID, userID string) (*conversationAccess, bool) {
	access, err := policy.LoadAccess(h.dbFor(c), conversationID, userID)
	if err != nil {
		httpx.ServerError(c, "load conversation access", err)
		return nil, false
	}
	return access, true
}

// requireMember loads the access and writes 403 when the caller is not a
// member. Returns nil when the request must stop.
func (h *MessengerHandler) requireMember(c *gin.Context, conversationID, userID string) *conversationAccess {
	access, ok := h.loadAccess(c, conversationID, userID)
	if !ok {
		return nil
	}
	if !access.IsMember {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Not a member of this conversation"))
		return nil
	}
	return access
}

// enforceDirectWritePolicy applies the 1:1 gate to a mutation that changes shared
// state (send, edit, reaction, voice mark, pin). Groups and notes are exempt: a
// personal block must never silence a group, and notes have no peer.
//
// It writes the response and returns false when the request must stop.
func (h *MessengerHandler) enforceDirectWritePolicy(c *gin.Context, access *conversationAccess, userID string) bool {
	if access == nil || access.IsGroup || access.IsNotes || access.OtherUserID == "" {
		return true
	}
	allowed, reason, err := h.canSendDirect(c, userID, access.OtherUserID)
	if err != nil {
		httpx.ServerError(c, "check direct message policy", err)
		return false
	}
	if !allowed {
		c.JSON(http.StatusForbidden, models.ErrorResponse(reason))
		return false
	}
	return true
}

// ─── 1:1 send policy wrapper ─────────────────────────────────────────────────

// canSendDirect delegates the blocks + privacy dm_policy check to the policy
// package while binding the request-scoped DB executor.
func (h *MessengerHandler) canSendDirect(c *gin.Context, senderID, recipientID string) (bool, string, error) {
	return policy.CanSendDirect(h.dbFor(c), senderID, recipientID)
}
