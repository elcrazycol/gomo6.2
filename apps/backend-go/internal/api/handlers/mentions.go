package handlers

import (
	"database/sql"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/google/uuid"
	"github.com/lib/pq"
)

// MentionProfile is the small public projection the @-mention chips and the
// autocomplete popup render: enough to link to the profile and draw its
// avatar, with every privacy gate already applied server-side.
type MentionProfile struct {
	// ID is kept even for a hidden profile so clients can match scoped
	// `profile_updated` invalidations against their cached row. It is never
	// exposed by the UI for a hidden mention (no link is rendered).
	ID          string  `json:"id"`
	PublicID    *int64  `json:"public_id,omitempty"`
	Username    string  `json:"username"`
	DisplayName *string `json:"display_name,omitempty"`
	AvatarURL   *string `json:"avatar_url"`
	// Hidden means the viewer may not open this profile / see its avatar
	// (block, anonymous mode, profile_visibility=nobody). The chip falls back
	// to plain non-clickable text.
	Hidden bool `json:"hidden,omitempty"`
}

const (
	mentionLookupMaxUsernames = 100
	mentionSearchDefaultLimit = 8
	mentionSearchMaxLimit     = 20
)

type mentionCandidate struct {
	id          string
	publicID    int64
	publicValid bool
	username    string
	displayName sql.NullString
	avatarURL   sql.NullString
}

func scanMentionCandidate(rows *sql.Rows) (mentionCandidate, error) {
	var c mentionCandidate
	var publicID sql.NullInt64
	if err := rows.Scan(&c.id, &publicID, &c.username, &c.displayName, &c.avatarURL); err != nil {
		return c, err
	}
	if publicID.Valid {
		c.publicID = publicID.Int64
		c.publicValid = true
	}
	return c, nil
}

func escapeLikePattern(value string) string {
	value = strings.ReplaceAll(value, `\`, `\\`)
	value = strings.ReplaceAll(value, `%`, `\%`)
	value = strings.ReplaceAll(value, `_`, `\_`)
	return value
}

// mentionSearchVisible applies the privacy rules for a candidate in the
// @-autocomplete. Search flags only gate other people: you can always find
// yourself. The mentions_policy audience is honored so an account that set
// "nobody" / "friends only" is not offered to the wrong viewer.
func mentionSearchVisible(vis privacy.ProfileVisibility, viewerID string, candidate mentionCandidate, numericID int64, hasNumericID bool) bool {
	if vis.Blocked || vis.BlockedByMe {
		return false
	}
	if vis.AnonymousFor(viewerID, candidate.id) {
		return false
	}
	if viewerID == candidate.id {
		return true
	}
	cfg := vis.Config
	if !vis.AllowsFor(cfg.ProfileVisibility, viewerID, candidate.id) ||
		!vis.AllowsFor(cfg.MentionsPolicy, viewerID, candidate.id) ||
		!cfg.SearchUsers {
		return false
	}
	if hasNumericID && candidate.publicValid && candidate.publicID == numericID {
		return cfg.SearchByPublicID
	}
	return cfg.SearchByUsername
}

func mentionProfilePublicID(vis privacy.ProfileVisibility, viewerID string, c mentionCandidate) *int64 {
	if !c.publicValid || !vis.AllowsFor(vis.Config.PublicIDVisibility, viewerID, c.id) {
		return nil
	}
	id := c.publicID
	return &id
}

func stringPointer(value sql.NullString) *string {
	if !value.Valid {
		return nil
	}
	v := value.String
	return &v
}

// SearchMentionUsers handles GET /api/v1/profiles/search?q=...
//
// It is the autocomplete source for @-mentions: a bounded username/display
// name contains-match (plus an exact account-number match for numeric input),
// filtered through the same privacy resolver every profile surface uses.
// Avatars are already resolved to the real / public stand-in / nothing for the
// viewer, and private-profile / search / mention-policy restrictions apply.
func (h *ProfilesHandler) SearchMentionUsers(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	if len([]rune(q)) > 64 {
		q = string([]rune(q)[:64])
	}

	limit := mentionSearchDefaultLimit
	if rawLimit := strings.TrimSpace(c.Query("limit")); rawLimit != "" {
		if n, err := strconv.Atoi(rawLimit); err == nil && n > 0 {
			limit = n
			if limit > mentionSearchMaxLimit {
				limit = mentionSearchMaxLimit
			}
		}
	}
	// Fetch a slightly larger candidate set so privacy filtering still yields
	// up to `limit` visible matches without dumping the whole directory.
	fetchLimit := limit * 4
	if fetchLimit < 20 {
		fetchLimit = 20
	}
	if fetchLimit > 80 {
		fetchLimit = 80
	}

	var (
		rows *sql.Rows
		err  error
	)
	numericID, hasNumericID := int64(0), false
	if q == "" {
		rows, err = h.db.QueryContext(c.Request.Context(), `
SELECT u.id::text, u.public_id, u.username, u.display_name, u.avatar_url
FROM users u
WHERE COALESCE(u.is_service, false) = false
  AND COALESCE(u.is_remote, false) = false
ORDER BY u.last_seen_at DESC NULLS LAST, u.created_at DESC
LIMIT $1`, fetchLimit)
	} else {
		if n, parseErr := strconv.ParseInt(q, 10, 64); parseErr == nil && n >= 0 {
			numericID, hasNumericID = n, true
		}
		numericArg := int64(-1)
		if hasNumericID {
			numericArg = numericID
		}
		escaped := escapeLikePattern(q)
		rows, err = h.db.QueryContext(c.Request.Context(), `
SELECT u.id::text, u.public_id, u.username, u.display_name, u.avatar_url
FROM users u
WHERE COALESCE(u.is_service, false) = false
  AND COALESCE(u.is_remote, false) = false
  AND (
    u.username ILIKE $1 ESCAPE '\'
    OR COALESCE(u.display_name, '') ILIKE $1 ESCAPE '\'
    OR u.public_id = $4
  )
ORDER BY
  CASE
    WHEN LOWER(u.username) = LOWER($3) THEN 0
    WHEN u.username ILIKE $2 ESCAPE '\' THEN 1
    WHEN u.public_id = $4 THEN 1
    ELSE 2
  END,
  u.username ASC
LIMIT $5`, "%"+escaped+"%", escaped+"%", q, numericArg, fetchLimit)
	}
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	candidates := make([]mentionCandidate, 0, fetchLimit)
	ids := make([]string, 0, fetchLimit)
	for rows.Next() {
		candidate, scanErr := scanMentionCandidate(rows)
		if scanErr != nil {
			httpx.ServerError(c, "handler error", scanErr)
			return
		}
		candidates = append(candidates, candidate)
		ids = append(ids, candidate.id)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	if len(candidates) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]MentionProfile{}))
		return
	}

	viewerID := httpx.AuthenticatedUserID(c)
	visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, ids)
	if err != nil {
		// Fail closed: never serve unfiltered avatar/profile rows.
		httpx.ServerError(c, "handler error", err)
		return
	}

	out := make([]MentionProfile, 0, limit)
	for _, candidate := range candidates {
		if len(out) >= limit {
			break
		}
		vis, ok := visibility[candidate.id]
		if !ok {
			continue
		}
		if !mentionSearchVisible(vis, viewerID, candidate, numericID, hasNumericID) {
			continue
		}
		profile := MentionProfile{
			ID:          candidate.id,
			PublicID:    mentionProfilePublicID(vis, viewerID, candidate),
			Username:    candidate.username,
			DisplayName: stringPointer(candidate.displayName),
			AvatarURL:   vis.AvatarFor(viewerID, candidate.id, stringPointer(candidate.avatarURL)),
		}
		out = append(out, profile)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(out))
}

// GetMentionProfiles handles GET /api/v1/profiles/mentions?usernames=a,b&ids=...
//
// Batched resolver for rendered @-mention chips: one request per tick resolves
// every mention on a page. Missing users are simply absent from the response;
// existing users whose identity/avatar must be hidden come back with
// hidden=true and avatar_url=null. Avatar URLs are resolved through the single
// privacy AvatarFor rule, so a public-avatar stand-in, a hidden avatar, a
// block or anonymous mode are all reflected without the client knowing the
// privacy settings.
func (h *ProfilesHandler) GetMentionProfiles(c *gin.Context) {
	names := make([]string, 0, 8)
	ids := make([]string, 0, 8)
	seenNames := make(map[string]struct{}, 8)
	seenIDs := make(map[string]struct{}, 8)

	addID := func(raw string) {
		parsed, err := uuid.Parse(strings.TrimSpace(raw))
		if err != nil {
			return
		}
		normalized := parsed.String()
		if len(names)+len(ids) >= mentionLookupMaxUsernames {
			return
		}
		if _, dup := seenIDs[normalized]; dup {
			return
		}
		seenIDs[normalized] = struct{}{}
		ids = append(ids, normalized)
	}
	addName := func(raw string) {
		name := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(raw), "@"))
		if name == "" {
			return
		}
		// A legacy mention node may carry its target UUID in the label slot.
		if parsed, err := uuid.Parse(name); err == nil {
			addID(parsed.String())
			return
		}
		if len(names)+len(ids) >= mentionLookupMaxUsernames {
			return
		}
		key := strings.ToLower(name)
		if _, dup := seenNames[key]; dup {
			return
		}
		seenNames[key] = struct{}{}
		names = append(names, key)
	}

	for _, part := range strings.Split(c.Query("usernames"), ",") {
		addName(part)
	}
	for _, part := range strings.Split(c.Query("ids"), ",") {
		addID(part)
	}

	if len(names) == 0 && len(ids) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]MentionProfile{}))
		return
	}

	rows, err := h.db.QueryContext(c.Request.Context(), `
SELECT u.id::text, u.public_id, u.username, u.display_name, u.avatar_url
FROM users u
WHERE LOWER(u.username) = ANY($1::text[])
   OR u.id = ANY($2::uuid[])`, pq.Array(names), pq.Array(ids))
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	defer rows.Close()

	candidates := make([]mentionCandidate, 0, len(names)+len(ids))
	matchedIDs := make([]string, 0, len(names)+len(ids))
	for rows.Next() {
		candidate, scanErr := scanMentionCandidate(rows)
		if scanErr != nil {
			httpx.ServerError(c, "handler error", scanErr)
			return
		}
		candidates = append(candidates, candidate)
		matchedIDs = append(matchedIDs, candidate.id)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}
	if len(candidates) == 0 {
		c.JSON(http.StatusOK, models.SuccessResponse([]MentionProfile{}))
		return
	}

	viewerID := httpx.AuthenticatedUserID(c)
	visibility, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, matchedIDs)
	if err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	out := make([]MentionProfile, 0, len(candidates))
	for _, candidate := range candidates {
		vis, ok := visibility[candidate.id]
		if !ok {
			continue
		}
		// Identity-level hiding: the viewer may not learn who this is or open
		// the profile. A filtered private profile (profile_visibility=friends
		// seen by a non-friend) stays linkable to the limited profile page; it
		// is the explicit "nobody" audience plus blocks/anonymous mode that
		// makes the profile absent.
		identityHidden := vis.Blocked ||
			vis.AnonymousFor(viewerID, candidate.id) ||
			(viewerID != candidate.id && !vis.StaffView && vis.Config.ProfileVisibility == privacy.AudienceNobody)

		profile := MentionProfile{
			ID:       candidate.id,
			Username: candidate.username,
		}
		if identityHidden {
			profile.Hidden = true
			profile.AvatarURL = nil
			out = append(out, profile)
			continue
		}
		profile.PublicID = mentionProfilePublicID(vis, viewerID, candidate)
		profile.DisplayName = stringPointer(candidate.displayName)
		profile.AvatarURL = vis.AvatarFor(viewerID, candidate.id, stringPointer(candidate.avatarURL))
		out = append(out, profile)
	}

	c.JSON(http.StatusOK, models.SuccessResponse(out))
}
