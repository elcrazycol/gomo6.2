package handlers

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/authz"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/tags"
	"github.com/google/uuid"
	"github.com/lib/pq"
)

// ── Admin tag dictionary editor ─────────────────────────────────────────────
//
// The public composer only needs the trusted dictionary + aliases; the
// admin editor in the dev dashboard needs the whole dictionary (trusted,
// pending, alias, rejected), usage counts and the ability to re-point the
// canonical tag of a group, alias arbitrary tags, unlink aliases, rename tags
// and block/unblock them.
//
// Every mutation is one transaction: tags.status/merged_into, thread_tags,
// threads.tags->'topic_tags' caches (tags.RefreshThreadCaches), moderation
// audit row, then cache invalidation + Meilisearch reindex of every affected
// thread after commit.

type adminTagAlias struct {
	ID     string `json:"id"`
	Slug   string `json:"slug"`
	Name   string `json:"name"`
	Status string `json:"status"`
}

type adminTagItem struct {
	ID              string          `json:"id"`
	Slug            string          `json:"slug"`
	Name            string          `json:"name"`
	Status          string          `json:"status"`
	MergedInto      *string         `json:"merged_into,omitempty"`
	MergedIntoSlug  string          `json:"merged_into_slug,omitempty"`
	MergedIntoName  string          `json:"merged_into_name,omitempty"`
	CanonicalID     string          `json:"canonical_id,omitempty"`
	CanonicalSlug   string          `json:"canonical_slug,omitempty"`
	CanonicalName   string          `json:"canonical_name,omitempty"`
	CanonicalStatus string          `json:"canonical_status,omitempty"`
	ThreadCount     int             `json:"thread_count"`
	Aliases         []adminTagAlias `json:"aliases"`
}

type tagAdminError struct {
	status  int
	message string
	code    models.ErrorCode
}

func (e *tagAdminError) Error() string { return e.message }

func respondTagAdminError(c *gin.Context, err error) {
	var te *tagAdminError
	if errors.As(err, &te) {
		if te.code != "" {
			c.JSON(te.status, models.ErrorResponseWithCode(te.code, te.message, nil))
		} else {
			c.JSON(te.status, models.ErrorResponse(te.message))
		}
		return
	}
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Tag not found"))
		return
	}
	httpx.ServerError(c, "tag admin action", err)
}

// requireTagAdmin is a defense-in-depth role check for handlers that may also
// be exercised directly in tests; the routes already carry adminOnlyMiddleware.
func (h *TagsHandler) requireTagAdmin(c *gin.Context) *auth.Claims {
	claims := httpx.EnsureAuth(c)
	if claims == nil {
		return nil
	}
	ok, err := authz.IsAdmin(c.Request.Context(), h.db, claims.UserID)
	if err != nil {
		httpx.ServerError(c, "check admin role", err)
		return nil
	}
	if !ok {
		c.JSON(http.StatusForbidden, models.ErrorResponse("Admin access required"))
		return nil
	}
	return claims
}

// AdminListTags — GET /api/v1/admin/tags.
// Every dictionary tag with its status, usage count, canonical target and the
// aliases pointing at it.
func (h *TagsHandler) AdminListTags(c *gin.Context) {
	if h.requireTagAdmin(c) == nil {
		return
	}
	rows, err := h.db.QueryContext(c.Request.Context(), `
		SELECT t.id::text, t.slug, t.name, t.status,
		       COALESCE(t.merged_into::text, ''),
		       COALESCE(mt.slug, ''), COALESCE(mt.name, ''),
		       COALESCE(tc.cnt, 0)::int
		FROM tags t
		LEFT JOIN tags mt ON mt.id = t.merged_into
		LEFT JOIN (
			SELECT tag_id, COUNT(*)::int AS cnt FROM thread_tags GROUP BY tag_id
		) tc ON tc.tag_id = t.id
		ORDER BY t.status, t.slug`)
	if err != nil {
		httpx.ServerError(c, "list admin tags", err)
		return
	}
	defer rows.Close()

	items := make([]adminTagItem, 0)
	for rows.Next() {
		var (
			it         adminTagItem
			mergedInto string
			mergedSlug string
			mergedName string
		)
		if err := rows.Scan(&it.ID, &it.Slug, &it.Name, &it.Status,
			&mergedInto, &mergedSlug, &mergedName, &it.ThreadCount); err != nil {
			httpx.ServerError(c, "scan admin tag", err)
			return
		}
		if mergedInto != "" {
			v := mergedInto
			it.MergedInto = &v
		}
		it.MergedIntoSlug = mergedSlug
		it.MergedIntoName = mergedName
		it.Aliases = []adminTagAlias{}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "iterate admin tags", err)
		return
	}

	byID := make(map[string]*adminTagItem, len(items))
	for i := range items {
		byID[items[i].ID] = &items[i]
	}
	for i := range items {
		it := &items[i]
		canonical := adminTagCanonical(it, byID)
		if canonical == nil {
			continue
		}
		it.CanonicalID = canonical.ID
		it.CanonicalSlug = canonical.Slug
		it.CanonicalName = canonical.Name
		it.CanonicalStatus = canonical.Status
		if canonical.ID != it.ID {
			canonical.Aliases = append(canonical.Aliases, adminTagAlias{
				ID: it.ID, Slug: it.Slug, Name: it.Name, Status: it.Status,
			})
		}
	}

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"items": items,
		"total": len(items),
	}))
}

// adminTagCanonical follows merged_into to the final non-alias tag. The
// visited set guards legacy/corrupt cycles so the listing can never hang.
func adminTagCanonical(item *adminTagItem, byID map[string]*adminTagItem) *adminTagItem {
	cur := item
	seen := map[string]bool{}
	for cur != nil && !seen[cur.ID] {
		seen[cur.ID] = true
		if cur.Status != tags.StatusAlias || cur.MergedInto == nil || *cur.MergedInto == "" {
			return cur
		}
		cur = byID[*cur.MergedInto]
	}
	return nil
}

type adminTagRow struct {
	ID         string
	Slug       string
	Name       string
	Status     string
	MergedInto string
}

func loadAdminTagForUpdate(ctx context.Context, tx *sql.Tx, id string) (*adminTagRow, error) {
	var (
		row    adminTagRow
		merged sql.NullString
	)
	err := tx.QueryRowContext(ctx, `
		SELECT id::text, slug, name, status, merged_into::text
		FROM tags WHERE id = $1 FOR UPDATE`, id).
		Scan(&row.ID, &row.Slug, &row.Name, &row.Status, &merged)
	if err != nil {
		return nil, err
	}
	if merged.Valid {
		row.MergedInto = merged.String
	}
	return &row, nil
}

// collectThreadsForTags returns every thread currently carrying any of ids.
func collectThreadsForTags(ctx context.Context, tx *sql.Tx, ids []string) ([]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT DISTINCT thread_id::text FROM thread_tags
		WHERE tag_id = ANY($1::uuid[])
		ORDER BY thread_id`, pq.Array(ids))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// insertTagAudit records one dictionary mutation in moderation_actions under
// target_type='tag' with optional old/new values.
func insertTagAudit(ctx context.Context, tx *sql.Tx, moderatorID, action, tagID, note, oldValue, newValue string) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO moderation_actions
			(moderator_id, action, target_type, target_id, note, old_value, new_value)
		VALUES ($1, $2, 'tag', $3, $4, $5, $6)`,
		moderatorID, action, tagID, note, oldValue, newValue)
	return err
}

func uniqueIDs(ids ...string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}

// AliasTag — POST /api/v1/admin/tags/:id/alias  body: {"target_tag_id":"..."}.
//
// Generalised alias/canonical-change operation:
//   - source may be trusted, pending, alias or rejected? rejected is refused;
//   - target is followed through its own alias chain to the final primary; a
//     pending final primary is promoted to trusted;
//   - all threads carrying the source (and any legacy aliases pointing at it)
//     move to the final primary, and those alias rows are re-pointed to it so
//     no chains remain;
//   - if the target is a direct alias of the source, the two swap roles: the
//     target becomes the new trusted primary and the old source becomes its
//     alias — this is how "make B the new main tag" works for B in A's group;
//   - self-merge and any alias cycle are rejected.
func (h *TagsHandler) AliasTag(c *gin.Context) {
	claims := h.requireTagAdmin(c)
	if claims == nil {
		return
	}
	sourceID := c.Param("id")
	if _, err := uuid.Parse(sourceID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid tag id"))
		return
	}
	var req struct {
		TargetTagID string `json:"target_tag_id"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.TargetTagID) == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("target_tag_id is required"))
		return
	}
	req.TargetTagID = strings.TrimSpace(req.TargetTagID)
	if _, err := uuid.Parse(req.TargetTagID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid target_tag_id"))
		return
	}
	if req.TargetTagID == sourceID {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Cannot alias a tag into itself"))
		return
	}

	ctx := c.Request.Context()
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		httpx.ServerError(c, "begin alias tag", err)
		return
	}
	defer tx.Rollback()

	source, err := loadAdminTagForUpdate(ctx, tx, sourceID)
	if err != nil {
		respondTagAdminError(c, err)
		return
	}
	if source.Status == tags.StatusRejected {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Blocked tag cannot be aliased"))
		return
	}

	target, err := loadAdminTagForUpdate(ctx, tx, req.TargetTagID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusNotFound, models.ErrorResponse("Target tag not found"))
			return
		}
		respondTagAdminError(c, err)
		return
	}
	if target.Status == tags.StatusRejected {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Target tag is blocked"))
		return
	}

	promoteTarget := false
	finalTarget := target
	if target.Status == tags.StatusAlias && target.MergedInto == source.ID {
		// B is an existing alias of A (source): promote B to primary and make
		// A an alias of B. The source must itself be a primary tag, otherwise
		// the swap would create a cycle.
		if source.Status == tags.StatusAlias {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Cannot promote an alias of an alias (cycle)"))
			return
		}
		promoteTarget = true
	} else {
		// Flatten the target's own alias chain (legacy data may still have
		// one). Any pointer back to the source would be a self/cycle merge.
		visited := map[string]bool{target.ID: true}
		for finalTarget.Status == tags.StatusAlias {
			if finalTarget.MergedInto == "" {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Target tag has a broken alias chain"))
				return
			}
			if finalTarget.MergedInto == source.ID || visited[finalTarget.MergedInto] {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Alias cycle detected"))
				return
			}
			visited[finalTarget.MergedInto] = true
			next, err := loadAdminTagForUpdate(ctx, tx, finalTarget.MergedInto)
			if err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					c.JSON(http.StatusBadRequest, models.ErrorResponse("Target tag has a broken alias chain"))
					return
				}
				respondTagAdminError(c, err)
				return
			}
			if next.Status == tags.StatusRejected {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("Target tag is blocked"))
				return
			}
			finalTarget = next
		}
		if finalTarget.ID == source.ID {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Cannot alias a tag into itself"))
			return
		}
	}

	// Direct aliases of the source (excluding a target being promoted) will be
	// re-pointed at the final target so the alias graph stays flat.
	aliasRows, err := tx.QueryContext(ctx, `
		SELECT id::text FROM tags WHERE merged_into = $1 FOR UPDATE`, sourceID)
	if err != nil {
		httpx.ServerError(c, "load source aliases", err)
		return
	}
	childAliases := make([]string, 0)
	for aliasRows.Next() {
		var id string
		if err := aliasRows.Scan(&id); err != nil {
			aliasRows.Close()
			httpx.ServerError(c, "scan source alias", err)
			return
		}
		if promoteTarget && id == target.ID {
			continue
		}
		childAliases = append(childAliases, id)
	}
	aliasRows.Close()
	if err := aliasRows.Err(); err != nil {
		httpx.ServerError(c, "iterate source aliases", err)
		return
	}

	// Thread ids are gathered before moving rows so every affected thread gets
	// its topic_tags cache rewritten and is reindexed after commit.
	tagScope := uniqueIDs(append([]string{sourceID, finalTarget.ID}, childAliases...)...)
	threadIDs, err := collectThreadsForTags(ctx, tx, tagScope)
	if err != nil {
		httpx.ServerError(c, "collect affected threads", err)
		return
	}

	// Re-point child aliases and source atomically.
	if len(childAliases) > 0 {
		if _, err := tx.ExecContext(ctx, `
			UPDATE tags SET merged_into = $2, updated_at = NOW()
			WHERE id = ANY($1::uuid[]) AND id != $2`, pq.Array(childAliases), finalTarget.ID); err != nil {
			httpx.ServerError(c, "repoint aliases", err)
			return
		}
	}
	// Also catch any other row pointing at the source (including a target
	// being promoted? excluded above by id != finalTarget).
	if _, err := tx.ExecContext(ctx, `
		UPDATE tags SET merged_into = $2, updated_at = NOW()
		WHERE merged_into = $1 AND id != $2`, sourceID, finalTarget.ID); err != nil {
		httpx.ServerError(c, "repoint source aliases", err)
		return
	}

	moveIDs := uniqueIDs(append([]string{sourceID}, childAliases...)...)
	// Defensive: move any thread_tags still sitting on old aliases too.
	if len(moveIDs) > 0 {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO thread_tags (thread_id, tag_id)
			SELECT thread_id, $2 FROM thread_tags WHERE tag_id = ANY($1::uuid[])
			ON CONFLICT DO NOTHING`, pq.Array(moveIDs), finalTarget.ID); err != nil {
			httpx.ServerError(c, "repoint thread tags", err)
			return
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM thread_tags WHERE tag_id = ANY($1::uuid[])`, pq.Array(moveIDs)); err != nil {
			httpx.ServerError(c, "detach old tag rows", err)
			return
		}
	}

	if promoteTarget {
		// target becomes the canonical trusted tag.
		if _, err := tx.ExecContext(ctx,
			`UPDATE tags SET status = 'trusted', merged_into = NULL, updated_at = NOW() WHERE id = $1`,
			finalTarget.ID); err != nil {
			httpx.ServerError(c, "promote target tag", err)
			return
		}
	}
	// The chosen canonical must always be trusted so the composer/dictionary
	// resolves it (promoting a pending primary keeps its threads working).
	if !promoteTarget && finalTarget.Status == tags.StatusPending {
		if _, err := tx.ExecContext(ctx,
			`UPDATE tags SET status = 'trusted', updated_at = NOW() WHERE id = $1 AND status = 'pending'`,
			finalTarget.ID); err != nil {
			httpx.ServerError(c, "promote target tag", err)
			return
		}
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE tags SET status = 'alias', merged_into = $2, updated_at = NOW()
		WHERE id = $1`, sourceID, finalTarget.ID); err != nil {
		httpx.ServerError(c, "alias source tag", err)
		return
	}

	if err := tags.RefreshThreadCaches(tx, threadIDs); err != nil {
		httpx.ServerError(c, "refresh thread tag cache", err)
		return
	}
	note := "#" + source.Slug + " → #" + finalTarget.Slug
	action := "tag_alias"
	if promoteTarget {
		action = "tag_repoint"
	}
	if err := insertTagAudit(ctx, tx, claims.UserID, action, sourceID, note, source.Status, finalTarget.Slug); err != nil {
		httpx.ServerError(c, "audit alias tag", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit alias tag", err)
		return
	}
	h.afterTagChange(threadIDs)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"id":          sourceID,
		"status":      tags.StatusAlias,
		"merged_into": finalTarget.ID,
		"target_slug": finalTarget.Slug,
	}))
}

// UnlinkTag — POST /api/v1/admin/tags/:id/unlink  optional body: {"status":"trusted"}.
// Removes an alias and returns the tag to a standalone dictionary entry
// (trusted by default; pending optional). Threads that were redirected when
// the alias was created stay on the old canonical tag — an unlink makes the
// tag usable again, it does not guess which historical posts to move back.
func (h *TagsHandler) UnlinkTag(c *gin.Context) {
	claims := h.requireTagAdmin(c)
	if claims == nil {
		return
	}
	tagID := c.Param("id")
	if _, err := uuid.Parse(tagID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid tag id"))
		return
	}
	newStatus := tags.StatusTrusted
	if c.Request.Body != nil && c.Request.ContentLength > 0 {
		var req struct {
			Status string `json:"status"`
		}
		if err := c.ShouldBindJSON(&req); err != nil && !errors.Is(err, io.EOF) {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
			return
		}
		if req.Status != "" {
			if req.Status != tags.StatusTrusted && req.Status != tags.StatusPending {
				c.JSON(http.StatusBadRequest, models.ErrorResponse("status must be trusted or pending"))
				return
			}
			newStatus = req.Status
		}
	}

	ctx := c.Request.Context()
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		httpx.ServerError(c, "begin unlink tag", err)
		return
	}
	defer tx.Rollback()

	source, err := loadAdminTagForUpdate(ctx, tx, tagID)
	if err != nil {
		respondTagAdminError(c, err)
		return
	}
	if source.Status != tags.StatusAlias {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Tag is not an alias"))
		return
	}
	threadIDs, err := collectThreadsForTags(ctx, tx, []string{tagID})
	if err != nil {
		httpx.ServerError(c, "collect affected threads", err)
		return
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE tags SET status = $2, merged_into = NULL, updated_at = NOW()
		WHERE id = $1`, tagID, newStatus); err != nil {
		httpx.ServerError(c, "unlink tag", err)
		return
	}
	if err := tags.RefreshThreadCaches(tx, threadIDs); err != nil {
		httpx.ServerError(c, "refresh thread tag cache", err)
		return
	}
	if err := insertTagAudit(ctx, tx, claims.UserID, "tag_unlink", tagID,
		"#"+source.Slug, source.MergedInto, newStatus); err != nil {
		httpx.ServerError(c, "audit unlink tag", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit unlink tag", err)
		return
	}
	h.afterTagChange(threadIDs)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"id": tagID, "status": newStatus, "merged_into": nil,
	}))
}

// UpdateTag — PATCH /api/v1/admin/tags/:id  body: {"name"?: "...", "slug"?: "..."}.
// Renames a tag; the slug is normalised with tags.Normalize (so it can never
// create a duplicate spelling) and uniqueness is checked inside the tx.
func (h *TagsHandler) UpdateTag(c *gin.Context) {
	claims := h.requireTagAdmin(c)
	if claims == nil {
		return
	}
	tagID := c.Param("id")
	if _, err := uuid.Parse(tagID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid tag id"))
		return
	}
	var req struct {
		Name *string `json:"name"`
		Slug *string `json:"slug"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid request body"))
		return
	}
	if req.Name == nil && req.Slug == nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("No tag fields to update"))
		return
	}

	newName := ""
	if req.Name != nil {
		newName = tags.Display(*req.Name)
		if newName == "" || len([]rune(newName)) > 40 {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Tag name must be 1-40 characters"))
			return
		}
	}
	newSlug := ""
	if req.Slug != nil {
		newSlug = tags.Normalize(*req.Slug)
		if newSlug == "" {
			c.JSON(http.StatusBadRequest, models.ErrorResponse("Tag slug is invalid"))
			return
		}
	}

	ctx := c.Request.Context()
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		httpx.ServerError(c, "begin update tag", err)
		return
	}
	defer tx.Rollback()

	source, err := loadAdminTagForUpdate(ctx, tx, tagID)
	if err != nil {
		respondTagAdminError(c, err)
		return
	}
	if newName == "" {
		newName = source.Name
	}
	if newSlug == "" {
		newSlug = source.Slug
	}
	if newName == source.Name && newSlug == source.Slug {
		c.JSON(http.StatusOK, models.SuccessResponse(adminTagAlias{
			ID: source.ID, Slug: source.Slug, Name: source.Name, Status: source.Status,
		}))
		return
	}
	if newSlug != source.Slug {
		var taken bool
		if err := tx.QueryRowContext(ctx,
			`SELECT EXISTS(SELECT 1 FROM tags WHERE slug = $1 AND id != $2)`,
			newSlug, tagID).Scan(&taken); err != nil {
			httpx.ServerError(c, "check tag slug", err)
			return
		}
		if taken {
			c.JSON(http.StatusConflict, models.ErrorResponseWithCode(
				models.ErrSlugTaken, "This tag slug is already taken", nil))
			return
		}
	}
	threadIDs, err := collectThreadsForTags(ctx, tx, []string{tagID})
	if err != nil {
		httpx.ServerError(c, "collect affected threads", err)
		return
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE tags SET name = $2, slug = $3, updated_at = NOW() WHERE id = $1`,
		tagID, newName, newSlug); err != nil {
		httpx.ServerError(c, "update tag", err)
		return
	}
	if err := tags.RefreshThreadCaches(tx, threadIDs); err != nil {
		httpx.ServerError(c, "refresh thread tag cache", err)
		return
	}
	if err := insertTagAudit(ctx, tx, claims.UserID, "tag_rename", tagID, "",
		source.Slug+":"+source.Name, newSlug+":"+newName); err != nil {
		httpx.ServerError(c, "audit rename tag", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit update tag", err)
		return
	}
	h.afterTagChange(threadIDs)

	c.JSON(http.StatusOK, models.SuccessResponse(adminTagAlias{
		ID: source.ID, Slug: newSlug, Name: newName, Status: source.Status,
	}))
}

// BlockTag — POST /api/v1/admin/tags/:id/block.
// Bans a tag (detaching it from every thread) and cascades to any aliases
// pointing at it so no alias can keep resolving through a blocked primary.
func (h *TagsHandler) BlockTag(c *gin.Context) {
	claims := h.requireTagAdmin(c)
	if claims == nil {
		return
	}
	tagID := c.Param("id")
	if _, err := uuid.Parse(tagID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid tag id"))
		return
	}
	ctx := c.Request.Context()
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		httpx.ServerError(c, "begin block tag", err)
		return
	}
	defer tx.Rollback()

	source, err := loadAdminTagForUpdate(ctx, tx, tagID)
	if err != nil {
		respondTagAdminError(c, err)
		return
	}
	if source.Status == tags.StatusRejected {
		c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
			"id": tagID, "status": tags.StatusRejected,
		}))
		return
	}

	aliasRows, err := tx.QueryContext(ctx, `
		SELECT id::text FROM tags WHERE merged_into = $1 FOR UPDATE`, tagID)
	if err != nil {
		httpx.ServerError(c, "load blocked aliases", err)
		return
	}
	aliasIDs := make([]string, 0)
	for aliasRows.Next() {
		var id string
		if err := aliasRows.Scan(&id); err != nil {
			aliasRows.Close()
			httpx.ServerError(c, "scan blocked alias", err)
			return
		}
		aliasIDs = append(aliasIDs, id)
	}
	aliasRows.Close()
	if err := aliasRows.Err(); err != nil {
		httpx.ServerError(c, "iterate blocked aliases", err)
		return
	}

	affected := uniqueIDs(append([]string{tagID}, aliasIDs...)...)
	threadIDs, err := collectThreadsForTags(ctx, tx, affected)
	if err != nil {
		httpx.ServerError(c, "collect affected threads", err)
		return
	}
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM thread_tags WHERE tag_id = ANY($1::uuid[])`, pq.Array(affected)); err != nil {
		httpx.ServerError(c, "detach blocked tag", err)
		return
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE tags SET status = 'rejected', merged_into = NULL, updated_at = NOW()
		WHERE id = $1`, tagID); err != nil {
		httpx.ServerError(c, "block tag", err)
		return
	}
	if len(aliasIDs) > 0 {
		if _, err := tx.ExecContext(ctx, `
			UPDATE tags SET status = 'rejected', merged_into = NULL, updated_at = NOW()
			WHERE id = ANY($1::uuid[])`, pq.Array(aliasIDs)); err != nil {
			httpx.ServerError(c, "block aliases", err)
			return
		}
	}
	if err := tags.RefreshThreadCaches(tx, threadIDs); err != nil {
		httpx.ServerError(c, "refresh thread tag cache", err)
		return
	}
	note := "#" + source.Slug
	if len(aliasIDs) > 0 {
		note += " (+ алиасы: " + strings.Join(aliasIDs, ",") + ")"
	}
	if err := insertTagAudit(ctx, tx, claims.UserID, "tag_block", tagID,
		note, source.Status, tags.StatusRejected); err != nil {
		httpx.ServerError(c, "audit block tag", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit block tag", err)
		return
	}
	h.afterTagChange(threadIDs)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"id": tagID, "status": tags.StatusRejected, "blocked_aliases": len(aliasIDs),
	}))
}

// UnblockTag — POST /api/v1/admin/tags/:id/unblock.
// Restores a blocked tag into the trusted dictionary (detached, no aliases).
func (h *TagsHandler) UnblockTag(c *gin.Context) {
	claims := h.requireTagAdmin(c)
	if claims == nil {
		return
	}
	tagID := c.Param("id")
	if _, err := uuid.Parse(tagID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid tag id"))
		return
	}
	ctx := c.Request.Context()
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		httpx.ServerError(c, "begin unblock tag", err)
		return
	}
	defer tx.Rollback()

	source, err := loadAdminTagForUpdate(ctx, tx, tagID)
	if err != nil {
		respondTagAdminError(c, err)
		return
	}
	if source.Status != tags.StatusRejected {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Tag is not blocked"))
		return
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE tags SET status = 'trusted', merged_into = NULL, updated_at = NOW()
		WHERE id = $1`, tagID); err != nil {
		httpx.ServerError(c, "unblock tag", err)
		return
	}
	if err := insertTagAudit(ctx, tx, claims.UserID, "tag_unblock", tagID,
		"#"+source.Slug, source.Status, tags.StatusTrusted); err != nil {
		httpx.ServerError(c, "audit unblock tag", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit unblock tag", err)
		return
	}
	h.afterTagChange(nil)

	c.JSON(http.StatusOK, models.SuccessResponse(gin.H{
		"id": tagID, "status": tags.StatusTrusted,
	}))
}
