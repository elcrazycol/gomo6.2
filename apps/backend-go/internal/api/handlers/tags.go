package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/cache"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/search"
	"github.com/gomo6/backend/internal/tags"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
)

// TagsHandler serves the public tag dictionary and the admin review surface
// for user-created ("grey"/pending) tags.
type TagsHandler struct {
	db            *sql.DB
	redis         *redis.Client
	searchIndexer *search.Indexer
}

func NewTagsHandler(db *sql.DB) *TagsHandler {
	return &TagsHandler{db: db}
}

func (h *TagsHandler) SetRedis(redis *redis.Client) { h.redis = redis }

func (h *TagsHandler) SetSearchIndexer(idx *search.Indexer) { h.searchIndexer = idx }

type tagAlias struct {
	Slug       string `json:"slug"`
	Name       string `json:"name"`
	TargetID   string `json:"target_id"`
	TargetSlug string `json:"target_slug"`
	TargetName string `json:"target_name"`
}

// ListTags returns the trusted dictionary, alias mappings and blocked slugs.
// Used by the composer (autocomplete / grey-vs-trusted colouring / alias
// replacement) and anywhere a tag is rendered.
//
// GET /api/v1/tags
func (h *TagsHandler) ListTags(c *gin.Context) {
	trusted := make([]tags.TagInfo, 0)
	rows, err := h.db.Query(`SELECT id, slug, name FROM tags WHERE status = 'trusted' ORDER BY name`)
	if err != nil {
		httpx.ServerError(c, "list trusted tags", err)
		return
	}
	for rows.Next() {
		var t tags.TagInfo
		if err := rows.Scan(&t.ID, &t.Slug, &t.Name); err != nil {
			rows.Close()
			httpx.ServerError(c, "scan trusted tag", err)
			return
		}
		t.Status = tags.StatusTrusted
		trusted = append(trusted, t)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		httpx.ServerError(c, "iterate trusted tags", err)
		return
	}
	rows.Close()

	aliases := make([]tagAlias, 0)
	aliasRows, err := h.db.Query(`
		SELECT a.slug, a.name, t.id, t.slug, t.name
		FROM tags a
		JOIN tags t ON t.id = a.merged_into
		WHERE a.status = 'alias' AND t.status = 'trusted'
		ORDER BY a.slug`)
	if err != nil {
		httpx.ServerError(c, "list tag aliases", err)
		return
	}
	for aliasRows.Next() {
		var a tagAlias
		if err := aliasRows.Scan(&a.Slug, &a.Name, &a.TargetID, &a.TargetSlug, &a.TargetName); err != nil {
			aliasRows.Close()
			httpx.ServerError(c, "scan tag alias", err)
			return
		}
		aliases = append(aliases, a)
	}
	if err := aliasRows.Err(); err != nil {
		aliasRows.Close()
		httpx.ServerError(c, "iterate tag aliases", err)
		return
	}
	aliasRows.Close()

	blocked := make([]string, 0)
	blockedRows, err := h.db.Query(`SELECT slug FROM tags WHERE status = 'rejected' ORDER BY slug`)
	if err != nil {
		httpx.ServerError(c, "list blocked tags", err)
		return
	}
	for blockedRows.Next() {
		var slug string
		if err := blockedRows.Scan(&slug); err != nil {
			blockedRows.Close()
			httpx.ServerError(c, "scan blocked tag", err)
			return
		}
		blocked = append(blocked, slug)
	}
	if err := blockedRows.Err(); err != nil {
		blockedRows.Close()
		httpx.ServerError(c, "iterate blocked tags", err)
		return
	}
	blockedRows.Close()

	c.JSON(http.StatusOK, models.SuccessResponse(map[string]interface{}{
		"tags":    trusted,
		"aliases": aliases,
		"blocked": blocked,
	}))
}

type pendingTagThread struct {
	ThreadID       string         `json:"thread_id"`
	PublicID       *int64         `json:"public_id,omitempty"`
	Title          string         `json:"title"`
	Content        string         `json:"content"`
	CreatedAt      time.Time      `json:"created_at"`
	AuthorID       *string        `json:"author_id,omitempty"`
	AuthorUsername string         `json:"author_username"`
	Tags           []tags.TagInfo `json:"tags"`
}

// ListPendingTagThreads is the admin feed of posts carrying grey tags: one
// entry per thread that has at least one pending tag, newest first.
//
// GET /api/v1/moderation/tags/pending?limit=&offset=
func (h *TagsHandler) ListPendingTagThreads(c *gin.Context) {
	limit := 50
	offset := 0
	if raw := c.Query("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 100 {
			limit = n
		}
	}
	if raw := c.Query("offset"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			offset = n
		}
	}

	rows, err := h.db.Query(`
		SELECT t.id, t.public_id, COALESCE(t.title, ''), COALESCE(t.content, ''), t.created_at,
		       t.user_id, COALESCE(u.username, ''),
		       (SELECT COALESCE(jsonb_agg(jsonb_build_object(
		                   'id', tg.id, 'slug', tg.slug, 'name', tg.name, 'status', tg.status
		               ) ORDER BY tg.created_at, tg.name), '[]'::jsonb)
		          FROM thread_tags tt
		          JOIN tags tg ON tg.id = tt.tag_id
		         WHERE tt.thread_id = t.id AND tg.status = 'pending') AS pending_tags
		FROM threads t
		LEFT JOIN users u ON u.id = t.user_id
		WHERE EXISTS (
		    SELECT 1 FROM thread_tags tt
		    JOIN tags tg ON tg.id = tt.tag_id
		    WHERE tt.thread_id = t.id AND tg.status = 'pending'
		)
		ORDER BY t.created_at DESC
		LIMIT $1 OFFSET $2`, limit, offset)
	if err != nil {
		httpx.ServerError(c, "list pending tag threads", err)
		return
	}
	defer rows.Close()

	items := make([]pendingTagThread, 0)
	for rows.Next() {
		var item pendingTagThread
		var publicID sql.NullInt64
		var authorIDStr sql.NullString
		var pendingJSON []byte
		if err := rows.Scan(
			&item.ThreadID, &publicID, &item.Title, &item.Content, &item.CreatedAt,
			&authorIDStr, &item.AuthorUsername, &pendingJSON,
		); err != nil {
			httpx.ServerError(c, "scan pending tag thread", err)
			return
		}
		if publicID.Valid {
			n := publicID.Int64
			item.PublicID = &n
		}
		if authorIDStr.Valid {
			s := authorIDStr.String
			item.AuthorID = &s
		}
		if len(pendingJSON) > 0 {
			if err := json.Unmarshal(pendingJSON, &item.Tags); err != nil {
				item.Tags = nil
			}
		}
		if item.Tags == nil {
			item.Tags = []tags.TagInfo{}
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		httpx.ServerError(c, "iterate pending tag threads", err)
		return
	}

	c.JSON(http.StatusOK, models.SuccessResponse(map[string]interface{}{
		"items":  items,
		"limit":  limit,
		"offset": offset,
	}))
}

// ApproveTag promotes a grey tag into the trusted dictionary.
//
// POST /api/v1/moderation/tags/:id/approve
func (h *TagsHandler) ApproveTag(c *gin.Context) {
	tagID := c.Param("id")
	if _, err := uuid.Parse(tagID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid tag id"))
		return
	}

	tx, err := h.db.Begin()
	if err != nil {
		httpx.ServerError(c, "begin approve tag", err)
		return
	}
	defer tx.Rollback()

	threadIDs, err := tagThreadIDs(tx, tagID)
	if err != nil {
		httpx.ServerError(c, "load tag threads", err)
		return
	}

	var info tags.TagInfo
	err = tx.QueryRow(`
		UPDATE tags SET status = 'trusted', updated_at = NOW()
		WHERE id = $1 AND status = 'pending'
		RETURNING id, slug, name, status`, tagID).Scan(&info.ID, &info.Slug, &info.Name, &info.Status)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Pending tag not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "approve tag", err)
		return
	}

	if err := tags.RefreshThreadCaches(tx, threadIDs); err != nil {
		httpx.ServerError(c, "refresh thread tag cache", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit approve tag", err)
		return
	}
	h.afterTagChange(threadIDs)
	c.JSON(http.StatusOK, models.SuccessResponse(info))
}

// RejectTag bans a grey tag: it is detached from every post and can never be
// attached again (normalised variants collapse to the same slug).
//
// POST /api/v1/moderation/tags/:id/reject
func (h *TagsHandler) RejectTag(c *gin.Context) {
	tagID := c.Param("id")
	if _, err := uuid.Parse(tagID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid tag id"))
		return
	}

	tx, err := h.db.Begin()
	if err != nil {
		httpx.ServerError(c, "begin reject tag", err)
		return
	}
	defer tx.Rollback()

	threadIDs, err := tagThreadIDs(tx, tagID)
	if err != nil {
		httpx.ServerError(c, "load tag threads", err)
		return
	}

	var info tags.TagInfo
	err = tx.QueryRow(`
		UPDATE tags SET status = 'rejected', merged_into = NULL, updated_at = NOW()
		WHERE id = $1 AND status = 'pending'
		RETURNING id, slug, name, status`, tagID).Scan(&info.ID, &info.Slug, &info.Name, &info.Status)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Pending tag not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "reject tag", err)
		return
	}
	if _, err := tx.Exec(`DELETE FROM thread_tags WHERE tag_id = $1`, tagID); err != nil {
		httpx.ServerError(c, "detach rejected tag", err)
		return
	}
	if err := tags.RefreshThreadCaches(tx, threadIDs); err != nil {
		httpx.ServerError(c, "refresh thread tag cache", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit reject tag", err)
		return
	}
	h.afterTagChange(threadIDs)
	c.JSON(http.StatusOK, models.SuccessResponse(info))
}

// MergeTag turns a grey tag into an alias of a trusted tag: every post that
// carried it now carries the target, and future typing of the grey spelling
// resolves to the trusted tag.
//
// POST /api/v1/moderation/tags/:id/merge   body: {"target_tag_id":"..."}
func (h *TagsHandler) MergeTag(c *gin.Context) {
	tagID := c.Param("id")
	if _, err := uuid.Parse(tagID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid tag id"))
		return
	}
	var req struct {
		TargetTagID string `json:"target_tag_id"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.TargetTagID == "" {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("target_tag_id is required"))
		return
	}
	if req.TargetTagID == tagID {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Cannot merge a tag into itself"))
		return
	}
	if _, err := uuid.Parse(req.TargetTagID); err != nil {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Invalid target_tag_id"))
		return
	}

	tx, err := h.db.Begin()
	if err != nil {
		httpx.ServerError(c, "begin merge tag", err)
		return
	}
	defer tx.Rollback()

	var sourceStatus string
	err = tx.QueryRow(`SELECT status FROM tags WHERE id = $1`, tagID).Scan(&sourceStatus)
	if err == sql.ErrNoRows {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Pending tag not found"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load source tag", err)
		return
	}
	if sourceStatus != tags.StatusPending {
		c.JSON(http.StatusNotFound, models.ErrorResponse("Pending tag not found"))
		return
	}

	var targetStatus string
	err = tx.QueryRow(`SELECT status FROM tags WHERE id = $1`, req.TargetTagID).Scan(&targetStatus)
	if err == sql.ErrNoRows || targetStatus != tags.StatusTrusted {
		c.JSON(http.StatusBadRequest, models.ErrorResponse("Target tag must be a trusted tag"))
		return
	}
	if err != nil {
		httpx.ServerError(c, "load target tag", err)
		return
	}

	threadIDs, err := tagThreadIDs(tx, tagID)
	if err != nil {
		httpx.ServerError(c, "load tag threads", err)
		return
	}

	if _, err := tx.Exec(`
		INSERT INTO thread_tags (thread_id, tag_id)
		SELECT thread_id, $2 FROM thread_tags WHERE tag_id = $1
		ON CONFLICT DO NOTHING`, tagID, req.TargetTagID); err != nil {
		httpx.ServerError(c, "repoint thread tags", err)
		return
	}
	if _, err := tx.Exec(`DELETE FROM thread_tags WHERE tag_id = $1`, tagID); err != nil {
		httpx.ServerError(c, "detach merged tag", err)
		return
	}

	var info tags.TagInfo
	err = tx.QueryRow(`
		UPDATE tags SET status = 'alias', merged_into = $2, updated_at = NOW()
		WHERE id = $1
		RETURNING id, slug, name, status`, tagID, req.TargetTagID).Scan(&info.ID, &info.Slug, &info.Name, &info.Status)
	if err != nil {
		httpx.ServerError(c, "merge tag", err)
		return
	}

	if err := tags.RefreshThreadCaches(tx, threadIDs); err != nil {
		httpx.ServerError(c, "refresh thread tag cache", err)
		return
	}
	if err := tx.Commit(); err != nil {
		httpx.ServerError(c, "commit merge tag", err)
		return
	}
	h.afterTagChange(threadIDs)
	c.JSON(http.StatusOK, models.SuccessResponse(info))
}

func tagThreadIDs(tx *sql.Tx, tagID string) ([]string, error) {
	rows, err := tx.Query(`SELECT thread_id FROM thread_tags WHERE tag_id = $1`, tagID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return ids, nil
}

func (h *TagsHandler) afterTagChange(threadIDs []string) {
	if h.redis != nil {
		cache.InvalidateCacheForFeed(h.redis)
		cache.InvalidateByPattern(h.redis, "data:/api/v1/threads*")
		cache.InvalidateByPattern(h.redis, "data:/api/v1/tags*")
		cache.InvalidateByPattern(h.redis, "data:/api/v1/search*")
	}
	if h.searchIndexer != nil {
		for _, id := range threadIDs {
			h.searchIndexer.SyncThread(id)
		}
	}
}
