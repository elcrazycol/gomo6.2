package handlers

import (
	"context"
	"database/sql"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/auth"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/metrics"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/gomo6/backend/internal/search"
	"github.com/google/uuid"
)

// SearchHandler handles full-text search across users, boards, threads, and posts.
type SearchHandler struct {
	db            *sql.DB
	searchService *search.Service // optional — nil falls back to PostgreSQL FTS
}

// NewSearchHandler creates a new SearchHandler.
func NewSearchHandler(db *sql.DB) *SearchHandler {
	return &SearchHandler{db: db}
}

// SetSearchService injects the Meilisearch engine. A nil (or disabled) service
// keeps the PostgreSQL full-text fallback in charge.
func (h *SearchHandler) SetSearchService(s *search.Service) {
	h.searchService = s
}

// SearchResult is the unified response for the search endpoint.
type SearchResult struct {
	Users     []map[string]interface{} `json:"users"`
	Boards    []map[string]interface{} `json:"boards"`
	Threads   []map[string]interface{} `json:"threads"`
	Posts     []map[string]interface{} `json:"posts"`
	WallPosts []map[string]interface{} `json:"wall_posts"`
}

// Per-category result caps. They match the historical SQL limits so the
// client-side slicing in the UI keeps working unchanged.
const (
	defaultUserLimit     = 24
	defaultBoardLimit    = 24
	defaultThreadLimit   = 60
	defaultPostLimit     = 30
	defaultWallPostLimit = 30
	maxSearchLimit       = 100
)

// searchOptions carries the parsed optional filters.
type searchOptions struct {
	types    map[string]bool // nil = every category
	authorID string          // resolved UUID, "" = no author filter
	since    int64           // unix seconds, 0 = no date filter
	recent   bool            // sort by created_at desc
	limit    int             // 0 = per-category default
}

func (o searchOptions) wants(category string) bool {
	return o.types == nil || o.types[category]
}

func (o searchOptions) sortClause() []string {
	if !o.recent {
		return nil // Meilisearch relevance order
	}
	return []string{"created_at:desc"}
}

func (o searchOptions) limitFor(def int) int {
	if o.limit > 0 {
		return o.limit
	}
	return def
}

// Search performs a full-text search across all searchable entities.
// GET /api/v1/search?q=...&type=threads,posts&author=<uuid|username>&since=30d&sort=recent&limit=50
//
// When a Meilisearch engine is configured the query is served by it (typo
// tolerance, prefix matching, filters); otherwise — or if the engine errors —
// the PostgreSQL full-text path runs instead.
//
// Search godoc
// @Summary      Full-text search
// @Description  Search across users, boards, threads, and posts
// @Tags         Search
// @Produce      json
// @Param        q query string true "Search query (min 2 chars)"
// @Param        type query string false "Categories: users,boards,threads,posts (default all)"
// @Param        author query string false "Restrict threads/posts to an author (UUID or username)"
// @Param        since query string false "Only results created after (unix seconds or 30d/12h/2w/6m/1y)"
// @Param        sort query string false "'recent' sorts by creation date, otherwise relevance"
// @Param        limit query int false "Per-category result cap (max 100)"
// @Success      200 {object} models.APIResponse
// @Router       /search [get]
func (h *SearchHandler) Search(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	if q == "" || len([]rune(q)) < 2 {
		c.JSON(http.StatusOK, models.SuccessResponse(emptySearchResult()))
		return
	}

	// Viewer identity (anonymous when no token). Used both for the SQL privacy
	// gate and the private-profile fallback on the engine path.
	var sqlViewerID interface{}
	viewerID := ""
	if claims, ok := c.Get("claims"); ok {
		if uc, ok2 := claims.(*auth.Claims); ok2 && uc != nil && uc.UserID != "" {
			sqlViewerID = uc.UserID
			viewerID = uc.UserID
		}
	}

	opts := searchOptions{
		types:  parseSearchTypes(c.Query("type")),
		since:  parseSince(c.Query("since")),
		recent: strings.EqualFold(strings.TrimSpace(c.Query("sort")), "recent"),
		limit:  parseSearchLimit(c.Query("limit")),
	}

	metrics.App.SearchRequested()

	// An author filter that names nobody yields no results rather than silently
	// dropping the filter and returning everything.
	if author := strings.TrimSpace(c.Query("author")); author != "" {
		opts.authorID = h.resolveAuthorID(c.Request.Context(), author)
		if opts.authorID == "" {
			c.JSON(http.StatusOK, models.SuccessResponse(emptySearchResult()))
			return
		}
	}

	var result SearchResult
	if h.searchService != nil && h.searchService.Enabled() {
		result = h.searchViaEngine(c.Request.Context(), q, viewerID, sqlViewerID, opts)
	} else {
		result = h.searchViaSQL(c.Request.Context(), q, sqlViewerID)
	}

	// Threads/posts authored by a user who hid their forum content
	// (private_profile + private_hide_threads) are dropped before the page is
	// returned. The engine index deliberately excludes private *profiles* but
	// keeps their public-board content, so this per-viewer pass is the only
	// correct gate for both the engine and the SQL fallback.
	if err := h.applySearchPrivacy(&result, viewerID, q); err != nil {
		httpx.ServerError(c, "handler error", err)
		return
	}

	c.JSON(http.StatusOK, models.SuccessResponse(result))
}

// searchViaEngine serves the query from Meilisearch. It degrades to the SQL
// path on any engine error so a search outage never becomes an API outage.
func (h *SearchHandler) searchViaEngine(ctx context.Context, q, viewerID string, sqlViewerID interface{}, opts searchOptions) SearchResult {
	result := emptySearchResult()

	sinceClause := ""
	if opts.since > 0 {
		sinceClause = "created_at >= " + strconv.FormatInt(opts.since, 10)
	}
	authorClause := ""
	if opts.authorID != "" {
		// authorID is a validated UUID, never raw user text.
		authorClause = "author_id = " + strconv.Quote(opts.authorID)
	}

	// Content is additionally pinned to public boards. Private profiles and
	// private-board content are not in the index at all, so this clause is the
	// belt to the indexer's braces.
	contentFilter := search.AndFilter(search.PublicContentClause(), authorClause, sinceClause)
	userFilter := search.AndFilter(sinceClause)
	boardFilter := search.AndFilter(sinceClause)
	// Wall posts are pinned to publicly visible walls (the index never holds a
	// private wall); author/since apply the same way.
	wallFilter := search.AndFilter(search.PublicWallClause(), authorClause, sinceClause)

	queries := make([]search.MultiQuery, 0, 5)
	if opts.wants("users") {
		queries = append(queries, search.MultiQuery{
			IndexKey: search.IndexUsers, Query: q, Filter: userFilter,
			Sort: opts.sortClause(), Limit: opts.limitFor(defaultUserLimit),
		})
	}
	if opts.wants("boards") {
		queries = append(queries, search.MultiQuery{
			IndexKey: search.IndexBoards, Query: q, Filter: boardFilter,
			Sort: opts.sortClause(), Limit: opts.limitFor(defaultBoardLimit),
		})
	}
	if opts.wants("threads") {
		queries = append(queries, search.MultiQuery{
			IndexKey: search.IndexThreads, Query: q, Filter: contentFilter,
			Sort: opts.sortClause(), Limit: opts.limitFor(defaultThreadLimit),
		})
	}
	if opts.wants("posts") {
		queries = append(queries, search.MultiQuery{
			IndexKey: search.IndexPosts, Query: q, Filter: contentFilter,
			Sort: opts.sortClause(), Limit: opts.limitFor(defaultPostLimit),
		})
	}
	if opts.wants("wall_posts") {
		queries = append(queries, search.MultiQuery{
			IndexKey: search.IndexWallPosts, Query: q, Filter: wallFilter,
			Sort: opts.sortClause(), Limit: opts.limitFor(defaultWallPostLimit),
		})
	}

	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	hits, err := h.searchService.MultiSearch(ctx, queries)
	if err != nil {
		log.Printf("[Search] meilisearch error, falling back to SQL: %v", err)
		metrics.App.SearchEngineFallback()
		return h.searchViaSQL(ctx, q, sqlViewerID)
	}
	metrics.App.SearchServedByEngine()

	if r, ok := hits[search.IndexUsers]; ok {
		result.Users = normaliseUsers(r.Hits)
	}
	if r, ok := hits[search.IndexBoards]; ok {
		result.Boards = normaliseBoards(r.Hits)
	}
	if r, ok := hits[search.IndexThreads]; ok {
		result.Threads = normaliseThreads(r.Hits)
	}
	if r, ok := hits[search.IndexPosts]; ok {
		result.Posts = normalisePosts(r.Hits)
	}
	if r, ok := hits[search.IndexWallPosts]; ok {
		result.WallPosts = normaliseWallPosts(r.Hits)
	}

	// Private profiles are deliberately absent from the index. The owner and
	// mutual friends still find them, mirroring the SQL surface's L1 rule.
	if opts.wants("users") && viewerID != "" {
		result.Users = mergeByID(result.Users,
			h.privateProfileUsers(ctx, q, viewerID, opts.limitFor(defaultUserLimit)))
	}
	// Private/hidden walls are not indexed either; add the wall posts the viewer
	// may see (their own wall, friends' visible walls) from PostgreSQL.
	if opts.wants("wall_posts") && viewerID != "" {
		result.WallPosts = mergeByID(result.WallPosts,
			h.wallPostsSQL(ctx, q, viewerID, opts.limitFor(defaultWallPostLimit)))
	}
	return result
}

// searchViaSQL is the PostgreSQL full-text fallback (rusian tsvector + GIN).
func (h *SearchHandler) searchViaSQL(ctx context.Context, q string, viewerID interface{}) SearchResult {
	result := emptySearchResult()

	// ── Users (profiles) ──────────────────────────────────────────────
	// L1 (security audit): private profiles must not be enumerable through
	// search. A private-profile user appears in results only for the owner
	// themself or a mutual friend; anonymous visitors and non-friends never
	// see them — mirroring the profiles endpoint, which hides the same rows.
	// The avatar CASE additionally strips avatars of private_hide_avatar
	// users (public AND private profiles) from everyone but the owner or a
	// mutual friend.
	result.Users = h.searchTable(ctx,
		`SELECT u.id, u.public_id, u.username, u.display_name,
		        CASE WHEN COALESCE(ps.private_hide_avatar, false)
		                  AND ($2::uuid IS NULL OR (u.id <> $2::uuid AND NOT EXISTS (
		                      SELECT 1 FROM friendships f
		                      WHERE (f.user1_id = u.id AND f.user2_id = $2::uuid)
		                         OR (f.user1_id = $2::uuid AND f.user2_id = u.id)
		                  )))
		             THEN NULL ELSE u.avatar_url END AS avatar_url
		 FROM users u
		 LEFT JOIN privacy_settings ps ON ps.user_id = u.id
		 WHERE u.is_remote = false
		   AND u.search_vector @@ plainto_tsquery('russian', $1)
		   AND (COALESCE(ps.private_profile, false) = false
		        OR ($2::uuid IS NOT NULL AND (
		            u.id = $2::uuid
		            OR EXISTS (
		                SELECT 1 FROM friendships f
		                WHERE (f.user1_id = u.id AND f.user2_id = $2::uuid)
		                   OR (f.user1_id = $2::uuid AND f.user2_id = u.id)
		            )
		        )))
		 ORDER BY ts_rank(u.search_vector, plainto_tsquery('russian', $1)) DESC
		 LIMIT 24`, q, viewerID)

	// ── Boards (gomosubs + regular boards) ───────────────────────────
	result.Boards = h.searchTable(ctx,
		`SELECT id, slug, name, description, cover_image_url, is_gomosub
		 FROM boards
		 WHERE search_vector @@ plainto_tsquery('russian', $1) AND visibility != 'private'
		 ORDER BY ts_rank(search_vector, plainto_tsquery('russian', $1)) DESC
		 LIMIT 24`, q)

	// ── Threads ───────────────────────────────────────────────────────
	result.Threads = h.searchTable(ctx,
		`SELECT t.id, t.public_id, t.title, t.content, t.created_at, t.updated_at, t.board_id,
		        b.slug AS board_slug, b.name AS board_name, b.is_gomosub AS board_is_gomosub,
		        t.user_id AS author_id
		 FROM threads t
		 LEFT JOIN boards b ON b.id = t.board_id
		 WHERE t.search_vector @@ plainto_tsquery('russian', $1) AND COALESCE(b.visibility, 'public') != 'private'
		 ORDER BY ts_rank(t.search_vector, plainto_tsquery('russian', $1)) DESC
		 LIMIT 60`, q)

	// ── Posts ─────────────────────────────────────────────────────────
	result.Posts = h.searchTable(ctx,
		`SELECT p.id, p.content, p.created_at, p.thread_id,
		        t.title AS thread_title, t.board_id, t.public_id AS thread_public_id,
		        b.slug AS board_slug, b.name AS board_name, b.is_gomosub AS board_is_gomosub,
		        p.user_id AS author_id, u.username, u.avatar_url
		 FROM posts p
		 JOIN threads t ON t.id = p.thread_id
		 LEFT JOIN boards b ON b.id = t.board_id
		 LEFT JOIN users u ON u.id = p.user_id
		 WHERE p.search_vector @@ plainto_tsquery('russian', $1) AND COALESCE(b.visibility, 'public') != 'private'
		 ORDER BY ts_rank(p.search_vector, plainto_tsquery('russian', $1)) DESC
		 LIMIT 30`, q)

	// ── Wall posts ────────────────────────────────────────────────────
	result.WallPosts = h.wallPostsSQL(ctx, q, viewerID, defaultWallPostLimit)

	return result
}

// privateProfileUsers returns private-profile users matching q that the viewer
// may see (the viewer themself or a mutual friend). The engine index excludes
// these rows by design, so the engine path calls this to avoid regressing the
// SQL surface's behaviour.
func (h *SearchHandler) privateProfileUsers(ctx context.Context, q, viewerID string, limit int) []map[string]interface{} {
	const query = `
		SELECT u.id, u.public_id, u.username, u.display_name, u.avatar_url
		FROM users u
		JOIN privacy_settings ps ON ps.user_id = u.id
		WHERE ps.private_profile IS TRUE
		  AND (u.username ILIKE '%' || $1 || '%'
		       OR COALESCE(u.display_name, '') ILIKE '%' || $1 || '%')
		  AND (u.id = $2::uuid OR EXISTS (
		      SELECT 1 FROM friendships f
		      WHERE (f.user1_id = u.id AND f.user2_id = $2::uuid)
		         OR (f.user1_id = $2::uuid AND f.user2_id = u.id)
		  ))
		ORDER BY u.username
		LIMIT $3`
	return h.searchTable(ctx, query, q, viewerID, limit)
}

// wallPostsSQL returns wall posts matching q that viewerID may see: posts on
// publicly visible walls plus the viewer's own / friends' visible walls. The
// engine index only holds public-wall posts, so this covers the private-wall
// case — both for the SQL fallback and, on the engine path, for an
// authenticated viewer.
func (h *SearchHandler) wallPostsSQL(ctx context.Context, q string, viewerID interface{}, limit int) []map[string]interface{} {
	query := `
		SELECT p.id, p.public_id, p.title, p.content, p.created_at, p.updated_at,
		       p.author_id, a.username AS author_username,
		       p.user_id AS wall_user_id, w.username AS wall_username
		FROM profile_wall_posts p
		LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
		JOIN users a ON a.id = p.author_id
		JOIN users w ON w.id = p.user_id
		WHERE (COALESCE(p.title, '') ILIKE '%' || $1 || '%'
		       OR COALESCE(p.content, '') ILIKE '%' || $1 || '%')
		  AND ` + privacy.WallVisibilityClause("p.user_id", "ps", "$2::uuid") + `
		ORDER BY p.created_at DESC
		LIMIT $3`
	return h.searchTable(ctx, query, q, viewerID, limit)
}

// resolveAuthorID accepts a UUID or a username and returns a user UUID ("" when
// nothing matches).
func (h *SearchHandler) resolveAuthorID(ctx context.Context, author string) string {
	if _, err := uuid.Parse(author); err == nil {
		return author
	}
	var id string
	if err := h.db.QueryRowContext(ctx,
		`SELECT id FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1`, author).Scan(&id); err == nil {
		return id
	}
	return ""
}

func parseSearchTypes(raw string) map[string]bool {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.EqualFold(raw, "all") {
		return nil
	}
	types := make(map[string]bool)
	for _, part := range strings.Split(raw, ",") {
		switch v := strings.TrimSpace(part); v {
		case "users", "boards", "threads", "posts":
			types[v] = true
		case "wall", "wall_posts":
			types["wall_posts"] = true
		}
	}
	if len(types) == 0 {
		return nil
	}
	return types
}

func parseSearchLimit(raw string) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n <= 0 {
		return 0
	}
	if n > maxSearchLimit {
		return maxSearchLimit
	}
	return n
}

// parseSince accepts unix seconds or a relative window (30d, 12h, 2w, 6m, 1y;
// m = 30 days) and returns unix seconds (0 = no filter).
func parseSince(raw string) int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	if n, err := strconv.ParseInt(raw, 10, 64); err == nil {
		return n
	}
	if len(raw) < 2 {
		return 0
	}
	n, err := strconv.ParseInt(raw[:len(raw)-1], 10, 64)
	if err != nil || n <= 0 {
		return 0
	}
	var unit time.Duration
	switch raw[len(raw)-1] {
	case 'h':
		unit = time.Hour
	case 'd':
		unit = 24 * time.Hour
	case 'w':
		unit = 7 * 24 * time.Hour
	case 'm':
		unit = 30 * 24 * time.Hour
	case 'y':
		unit = 365 * 24 * time.Hour
	default:
		return 0
	}
	return time.Now().Add(-time.Duration(n) * unit).Unix()
}

func emptySearchResult() SearchResult {
	return SearchResult{
		Users:     []map[string]interface{}{},
		Boards:    []map[string]interface{}{},
		Threads:   []map[string]interface{}{},
		Posts:     []map[string]interface{}{},
		WallPosts: []map[string]interface{}{},
	}
}

// ── Engine hit normalisation ────────────────────────────────────────────────
// The index documents are richer than the API response; these pick and rename
// the fields the frontend contract expects, and turn the indexed unix
// timestamps back into RFC3339 strings (the shape PostgreSQL returned).

func normaliseUsers(hits []map[string]interface{}) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(hits))
	for _, h := range hits {
		out = append(out, map[string]interface{}{
			"id":           h["id"],
			"public_id":    h["public_id"],
			"username":     h["username"],
			"display_name": h["display_name"],
			"avatar_url":   h["avatar_url"],
		})
	}
	return out
}

func normaliseBoards(hits []map[string]interface{}) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(hits))
	for _, h := range hits {
		out = append(out, map[string]interface{}{
			"id":              h["id"],
			"slug":            h["slug"],
			"name":            h["name"],
			"description":     h["description"],
			"cover_image_url": h["cover_image_url"],
			"is_gomosub":      h["is_gomosub"],
		})
	}
	return out
}

func normaliseThreads(hits []map[string]interface{}) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(hits))
	for _, h := range hits {
		out = append(out, map[string]interface{}{
			"id":               h["id"],
			"public_id":        h["public_id"],
			"title":            h["title"],
			"content":          h["content"],
			"created_at":       unixToRFC3339(h["created_at"]),
			"updated_at":       unixToRFC3339(h["updated_at"]),
			"board_id":         h["board_id"],
			"board_slug":       h["board_slug"],
			"board_name":       h["board_name"],
			"board_is_gomosub": h["board_is_gomosub"],
			"author_id":        h["author_id"],
		})
	}
	return out
}

func normalisePosts(hits []map[string]interface{}) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(hits))
	for _, h := range hits {
		out = append(out, map[string]interface{}{
			"id":               h["id"],
			"content":          h["content"],
			"created_at":       unixToRFC3339(h["created_at"]),
			"thread_id":        h["thread_id"],
			"thread_public_id": h["thread_public_id"],
			"thread_title":     h["thread_title"],
			"board_id":         h["board_id"],
			"board_slug":       h["board_slug"],
			"board_name":       h["board_name"],
			"board_is_gomosub": h["board_is_gomosub"],
			"author_id":        h["author_id"],
			"username":         h["author_username"],
			"avatar_url":       h["author_avatar_url"],
		})
	}
	return out
}

func normaliseWallPosts(hits []map[string]interface{}) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(hits))
	for _, h := range hits {
		out = append(out, map[string]interface{}{
			"id":              h["id"],
			"public_id":       h["public_id"],
			"title":           h["title"],
			"content":         h["content"],
			"created_at":      unixToRFC3339(h["created_at"]),
			"updated_at":      unixToRFC3339(h["updated_at"]),
			"author_id":       h["author_id"],
			"author_username": h["author_username"],
			"wall_user_id":    h["wall_user_id"],
			"wall_username":   h["wall_username"],
		})
	}
	return out
}

func unixToRFC3339(v interface{}) interface{} {
	switch n := v.(type) {
	case float64:
		return time.Unix(int64(n), 0).UTC().Format(time.RFC3339)
	case int64:
		return time.Unix(n, 0).UTC().Format(time.RFC3339)
	default:
		return v
	}
}

// mergeByID appends extra rows whose id is not already present in primary.
func mergeByID(primary, extra []map[string]interface{}) []map[string]interface{} {
	if len(extra) == 0 {
		return primary
	}
	seen := make(map[string]bool, len(primary))
	for _, u := range primary {
		if id, ok := u["id"].(string); ok {
			seen[id] = true
		}
	}
	for _, u := range extra {
		id, _ := u["id"].(string)
		if id != "" && seen[id] {
			continue
		}
		primary = append(primary, u)
	}
	return primary
}

// searchTable is a helper that executes a query and returns the rows as JSON maps.
func (h *SearchHandler) searchTable(ctx context.Context, query string, args ...interface{}) []map[string]interface{} {
	rows, err := h.db.QueryContext(ctx, query, args...)
	if err != nil {
		log.Printf("[Search] query error: %v", err)
		return []map[string]interface{}{}
	}
	defer rows.Close()

	columns, err := rows.Columns()
	if err != nil {
		return []map[string]interface{}{}
	}

	var results []map[string]interface{}
	for rows.Next() {
		values := make([]interface{}, len(columns))
		valuePtrs := make([]interface{}, len(columns))
		for i := range columns {
			valuePtrs[i] = &values[i]
		}

		if err := rows.Scan(valuePtrs...); err != nil {
			continue
		}

		row := make(map[string]interface{})
		for i, col := range columns {
			val := values[i]
			if b, ok := val.([]byte); ok {
				row[col] = string(b)
			} else {
				row[col] = val
			}
		}
		results = append(results, row)
	}

	if results == nil {
		return []map[string]interface{}{}
	}
	return results
}

// applySearchPrivacy applies the whole v2 privacy config to a result page in a
// single batched resolution: user hits are dropped when their owner is anonymous,
// hidden from user search, blocked, a private profile the viewer may not open,
// or found only by a username they excluded; thread/post hits follow
// threads_visibility / replies_visibility / search_content; anonymous authors
// are redacted to «anon»; avatars follow avatar_visibility.
func (h *SearchHandler) applySearchPrivacy(result *SearchResult, viewerID, q string) error {
	if result == nil {
		return nil
	}
	ids := make([]string, 0, len(result.Users)+len(result.Threads)+len(result.Posts))
	seen := make(map[string]struct{}, cap(ids))
	add := func(id string) {
		if id == "" {
			return
		}
		if _, ok := seen[id]; ok {
			return
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	for _, row := range result.Users {
		id, _ := row["id"].(string)
		add(id)
	}
	for _, row := range result.Threads {
		id, _ := row["author_id"].(string)
		add(id)
	}
	for _, row := range result.Posts {
		id, _ := row["author_id"].(string)
		add(id)
	}
	if len(ids) == 0 {
		return nil
	}

	visMap, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, ids)
	if err != nil {
		return err
	}
	threadHidden := privacy.HiddenContentFrom(visMap, viewerID, func(c privacy.Config) privacy.Audience {
		return c.ThreadsVisibility
	})
	postHidden := privacy.HiddenContentFrom(visMap, viewerID, func(c privacy.Config) privacy.Audience {
		return c.RepliesVisibility
	})
	anon := privacy.AnonymousFrom(visMap, viewerID)
	for id, vis := range visMap {
		if !vis.Config.SearchContent {
			threadHidden[id] = true
			postHidden[id] = true
		}
	}

	query := strings.ToLower(strings.TrimSpace(q))
	users := result.Users[:0]
	for _, row := range result.Users {
		id, _ := row["id"].(string)
		vis, ok := visMap[id]
		if !ok {
			users = append(users, row)
			continue
		}
		if vis.Blocked || vis.Filter || vis.AnonymousFor(viewerID, id) ||
			!vis.AllowsFor(vis.Config.ProfileVisibility, viewerID, id) ||
			!vis.Config.SearchUsers {
			continue
		}
		if !vis.Config.SearchByUsername && query != "" {
			username, _ := row["username"].(string)
			if strings.Contains(strings.ToLower(username), query) {
				continue
			}
		}
		if !vis.AllowsFor(vis.Config.AvatarVisibility, viewerID, id) {
			row["avatar_url"] = nil
		}
		users = append(users, row)
	}
	result.Users = users

	filter := func(rows []map[string]interface{}, hidden map[string]bool) []map[string]interface{} {
		kept := rows[:0]
		for _, row := range rows {
			id, _ := row["author_id"].(string)
			if id != "" && hidden[id] {
				continue
			}
			if id != "" && anon[id] {
				row["username"] = "anon"
				row["display_name"] = nil
				row["avatar_url"] = nil
				row["public_id"] = nil
				row["author_username"] = "anon"
				row["author_avatar_url"] = nil
				row["is_anonymous"] = true
			} else if id != "" {
				if vis, ok := visMap[id]; ok && !vis.AllowsFor(vis.Config.AvatarVisibility, viewerID, id) {
					row["avatar_url"] = nil
					row["author_avatar_url"] = nil
				}
			}
			kept = append(kept, row)
		}
		return kept
	}
	result.Threads = filter(result.Threads, threadHidden)
	result.Posts = filter(result.Posts, postHidden)
	return nil
}

// stripHiddenSearchContent drops thread/post hits authored by users whose
// forum content is hidden from the viewer (private_profile +
// private_hide_threads, or a block). Search is a public enumeration surface,
// so the gate must run per viewer on both the engine and SQL paths — the
// index itself only excludes private profiles, not their public-board posts.
func (h *SearchHandler) stripHiddenSearchContent(result *SearchResult, viewerID string) error {
	if result == nil {
		return nil
	}
	authorIDs := make([]string, 0, len(result.Threads)+len(result.Posts))
	seen := make(map[string]struct{}, len(result.Threads)+len(result.Posts))
	collect := func(rows []map[string]interface{}) {
		for _, row := range rows {
			id, _ := row["author_id"].(string)
			if id == "" {
				continue
			}
			if _, ok := seen[id]; ok {
				continue
			}
			seen[id] = struct{}{}
			authorIDs = append(authorIDs, id)
		}
	}
	collect(result.Threads)
	collect(result.Posts)
	if len(authorIDs) == 0 {
		return nil
	}
	visMap, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, authorIDs)
	if err != nil {
		return err
	}
	threadHidden := privacy.HiddenContentFrom(visMap, viewerID, func(c privacy.Config) privacy.Audience {
		return c.ThreadsVisibility
	})
	postHidden := privacy.HiddenContentFrom(visMap, viewerID, func(c privacy.Config) privacy.Audience {
		return c.RepliesVisibility
	})
	anon := privacy.AnonymousFrom(visMap, viewerID)
	for id, vis := range visMap {
		if !vis.Config.SearchContent {
			threadHidden[id] = true
			postHidden[id] = true
		}
	}
	filter := func(rows []map[string]interface{}, hidden map[string]bool) []map[string]interface{} {
		kept := rows[:0]
		for _, row := range rows {
			id, _ := row["author_id"].(string)
			if id != "" && hidden[id] {
				continue
			}
			if id != "" && anon[id] {
				row["username"] = "anon"
				row["display_name"] = nil
				row["avatar_url"] = nil
				row["public_id"] = nil
				row["author_username"] = "anon"
				row["author_avatar_url"] = nil
				row["is_anonymous"] = true
			}
			kept = append(kept, row)
		}
		return kept
	}
	result.Threads = filter(result.Threads, threadHidden)
	result.Posts = filter(result.Posts, postHidden)
	return nil
}

// stripSearchAvatars nils out the avatar_url of every search hit whose
// author hides it from the viewer (private_hide_avatar on a public or
// private profile; the author and mutual friends are exempt). Users carry
// their own id, posts carry author_id; threads and wall posts embed no avatar
// and need nothing. Only hits that actually carry an avatar trigger the
// visibility lookup. Fail-closed: a resolution error is returned and the
// caller must abort rather than serve unfiltered rows.
func (h *SearchHandler) stripSearchAvatars(result SearchResult, viewerID string) error {
	type avatarSlot struct {
		row map[string]interface{}
		id  string
	}
	var slots []avatarSlot
	var ids []string
	seen := make(map[string]struct{})
	collect := func(row map[string]interface{}, idKey string) {
		if row == nil {
			return
		}
		if av, _ := row["avatar_url"].(string); av == "" {
			return
		}
		id, _ := row[idKey].(string)
		if id == "" {
			return
		}
		slots = append(slots, avatarSlot{row: row, id: id})
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			ids = append(ids, id)
		}
	}
	for _, row := range result.Users {
		collect(row, "id")
	}
	for _, row := range result.Posts {
		collect(row, "author_id")
	}
	if len(ids) == 0 {
		return nil
	}
	hidden, err := privacy.HiddenAvatarIDs(h.db, viewerID, ids)
	if err != nil {
		return err
	}
	for _, s := range slots {
		if hidden[s.id] {
			s.row["avatar_url"] = nil
		}
	}
	return nil
}
