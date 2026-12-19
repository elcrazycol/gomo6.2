package rpc

import (
	"database/sql"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/google/uuid"
)

// voteDetailsUser is one public profile row in a voters list.
type voteDetailsUser struct {
	ID              string  `json:"id"`
	Username        string  `json:"username"`
	DisplayName     *string `json:"display_name,omitempty"`
	PublicID        *int64  `json:"public_id,omitempty"`
	AvatarURL       *string `json:"avatar_url,omitempty"`
	NicknameEmojiID *string `json:"nickname_emoji_id,omitempty"`
}

type voteDetailsSide struct {
	Users   []voteDetailsUser `json:"users"`
	Count   int               `json:"count"`
	HasMore bool              `json:"has_more"`
}

type voteDetailsResponse struct {
	ContentID      string           `json:"content_id"`
	Kind           string           `json:"kind"`
	VoteScore      int              `json:"vote_score"`
	MyVote         int              `json:"my_vote"`
	UpvotesCount   int              `json:"upvotes_count"`
	DownvotesCount int              `json:"downvotes_count"`
	Upvoters       *voteDetailsSide `json:"upvoters,omitempty"`
	Downvoters     *voteDetailsSide `json:"downvoters,omitempty"`
}

// GetThreadVoteDetails handles GET /api/v1/threads/:id/votes.
func (h *RPCHandler) GetThreadVoteDetails(c *gin.Context) {
	h.getContentVoteDetails(c, threadVoteTarget)
}

// GetWallPostVoteDetails handles GET /api/v1/wall-posts/:id/votes.
func (h *RPCHandler) GetWallPostVoteDetails(c *gin.Context) {
	h.getContentVoteDetails(c, wallPostVoteTarget)
}

// GetPostVoteDetails handles GET /api/v1/posts/:id/votes (thread comments).
func (h *RPCHandler) GetPostVoteDetails(c *gin.Context) {
	h.getContentVoteDetails(c, postCommentVoteTarget)
}

// GetWallCommentVoteDetails handles GET /api/v1/wall-comments/:id/votes.
func (h *RPCHandler) GetWallCommentVoteDetails(c *gin.Context) {
	h.getContentVoteDetails(c, wallCommentVoteTarget)
}

// getContentVoteDetails returns the score/counters plus the public lists of
// upvoters and/or downvoters. ?value=1 or ?value=-1 limits the response to one
// side (used by the long-press popover); omitting it returns both (votes page).
func (h *RPCHandler) getContentVoteDetails(c *gin.Context, target voteTarget) {
	contentID := c.Param("id")
	if _, err := uuid.Parse(contentID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid content ID"))
		return
	}

	viewerID := rpcLikesViewerID(c)
	_, wallOwnerID, found, err := h.lookupVoteTarget(target, contentID)
	if err != nil {
		httpx.ServerError(c, "content lookup failed", err)
		return
	}
	if !found {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
		return
	}
	visible, err := h.canViewVoteTarget(target, contentID, viewerID, wallOwnerID)
	if err != nil {
		httpx.ServerError(c, "content visibility check failed", err)
		return
	}
	if !visible {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Content not found"))
		return
	}

	var upvotes, downvotes int
	if err := h.db.QueryRow(
		`SELECT upvotes_count, downvotes_count FROM `+target.table+` WHERE id = $1`, contentID,
	).Scan(&upvotes, &downvotes); err != nil {
		httpx.ServerError(c, "vote counters read failed", err)
		return
	}

	myVote := 0
	if viewerID != "" {
		if err := h.db.QueryRow(`
			SELECT COALESCE((
				SELECT value FROM `+target.voteTable+`
				WHERE `+target.voteIDColumn+` = $1 AND user_id = $2
			), 0)`, contentID, viewerID).Scan(&myVote); err != nil {
			httpx.ServerError(c, "viewer vote read failed", err)
			return
		}
	}

	limit := 50
	if raw := c.Query("limit"); raw != "" {
		if n, parseErr := strconv.Atoi(raw); parseErr == nil && n > 0 && n <= 100 {
			limit = n
		}
	}
	offset := 0
	if raw := c.Query("offset"); raw != "" {
		if n, parseErr := strconv.Atoi(raw); parseErr == nil && n >= 0 {
			offset = n
		}
	}

	wantUp, wantDown := true, true
	switch c.Query("value") {
	case "1":
		wantDown = false
	case "-1":
		wantUp = false
	}

	resp := voteDetailsResponse{
		ContentID:      contentID,
		Kind:           target.kind,
		VoteScore:      upvotes - downvotes,
		MyVote:         myVote,
		UpvotesCount:   upvotes,
		DownvotesCount: downvotes,
	}
	if wantUp {
		side, err := h.loadVoteDetailsSide(target, contentID, 1, upvotes, limit, offset, viewerID)
		if err != nil {
			httpx.ServerError(c, "upvoters read failed", err)
			return
		}
		resp.Upvoters = side
	}
	if wantDown {
		side, err := h.loadVoteDetailsSide(target, contentID, -1, downvotes, limit, offset, viewerID)
		if err != nil {
			httpx.ServerError(c, "downvoters read failed", err)
			return
		}
		resp.Downvoters = side
	}

	c.JSON(http.StatusOK, models.SuccessResponse(resp))
}

func (h *RPCHandler) loadVoteDetailsSide(
	target voteTarget,
	contentID string,
	value int,
	count int,
	limit int,
	offset int,
	viewerID string,
) (*voteDetailsSide, error) {
	rows, err := h.db.Query(`
		SELECT u.id::text, u.username, u.display_name, u.public_id, u.avatar_url, u.nickname_emoji_id
		FROM `+target.voteTable+` v
		INNER JOIN users u ON u.id = v.user_id
		WHERE v.`+target.voteIDColumn+` = $1 AND v.value = $2
		ORDER BY v.created_at DESC
		LIMIT $3 OFFSET $4
	`, contentID, value, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	users := make([]voteDetailsUser, 0)
	ids := make([]string, 0)
	avatars := make([]*string, 0)
	for rows.Next() {
		var user voteDetailsUser
		var displayName, avatarURL, nicknameEmojiID sql.NullString
		var publicID sql.NullInt64
		if err := rows.Scan(
			&user.ID, &user.Username, &displayName, &publicID, &avatarURL, &nicknameEmojiID,
		); err != nil {
			return nil, err
		}
		if displayName.Valid {
			user.DisplayName = &displayName.String
		}
		if publicID.Valid {
			user.PublicID = &publicID.Int64
		}
		if avatarURL.Valid {
			user.AvatarURL = &avatarURL.String
		}
		if nicknameEmojiID.Valid {
			user.NicknameEmojiID = &nicknameEmojiID.String
		}
		users = append(users, user)
		ids = append(ids, user.ID)
		avatars = append(avatars, user.AvatarURL)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if err := privacy.StripHiddenAvatars(h.db, viewerID, ids, avatars); err != nil {
		return nil, err
	}
	for i := range users {
		users[i].AvatarURL = avatars[i]
	}

	return &voteDetailsSide{
		Users:   users,
		Count:   count,
		HasMore: offset+len(users) < count,
	}, nil
}
