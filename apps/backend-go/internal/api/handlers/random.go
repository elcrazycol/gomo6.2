package handlers

import (
	"database/sql"
	"encoding/json"
	"math/rand"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gomo6/backend/internal/httpx"
	"github.com/gomo6/backend/internal/models"
	"github.com/gomo6/backend/internal/privacy"
	"github.com/redis/go-redis/v9"
)

// RandomHandler serves «Mr. рандомность»: a mixed handful of random public
// content — a thread, a wall post, a profile, a wall comment, a g-sub — for the
// feed sidebar.
//
// `ORDER BY random()` is a full scan + sort, and this endpoint is public, so the
// pool of candidates is built at most once per TTL and cached in Redis; every
// request then just shuffles the cached pool (O(1), no DB work). The pool is
// refreshed lazily (first request after expiry, guarded by a short lock so a
// burst does not stampede the DB). Without Redis it falls back to building the
// pool per request.
type RandomHandler struct {
	db    *sql.DB
	redis *redis.Client
}

func NewRandomHandler(db *sql.DB, redisClient *redis.Client) *RandomHandler {
	return &RandomHandler{db: db, redis: redisClient}
}

// randomItem is one row of the random block. The frontend turns it into a link;
// `href` is intentionally not built here (routing lives in the app).
type randomItem struct {
	Type       string `json:"type"` // thread | wall_post | profile | wall_comment | gomosub
	ID         string `json:"id"`
	PublicID   *int64 `json:"public_id,omitempty"`
	Label      string `json:"label"`
	Sublabel   string `json:"sublabel,omitempty"`
	BoardSlug  string `json:"board_slug,omitempty"`
	IsGomosub  bool   `json:"is_gomosub,omitempty"`
	WallUserID string `json:"wall_user_id,omitempty"`
	// AuthorID is the thread author, used to apply the private_hide_threads
	// rule per viewer. It is public data (the thread itself carries user_id),
	// so it is safe to include in the cached pool.
	AuthorID string `json:"author_id,omitempty"`
	// WallUserPublicID is the wall owner's number; PostPublicID is the number of
	// the wall post a comment hangs off. Both exist so the sidebar can link with
	// public numbers instead of falling back to UUIDs.
	WallUserPublicID *int64  `json:"wall_user_public_id,omitempty"`
	PostID           string  `json:"post_id,omitempty"`
	PostPublicID     *int64  `json:"post_public_id,omitempty"`
	Username         string  `json:"username,omitempty"`
	AvatarURL        *string `json:"avatar_url,omitempty"`
	// Media preview for the small square on the right of a thread/post row.
	ThumbURL  string `json:"thumb_url,omitempty"`
	MediaKind string `json:"media_kind,omitempty"` // "image" | "video"
}

const (
	// Candidates fetched per type when (re)building the cached pool.
	randomPoolPerType = 12
	randomDefault     = 6
	randomMax         = 20
	randomCacheTTL    = 5 * time.Minute
	randomLockTTL     = 30 * time.Second
	randomCacheKey    = "random:pool:v1"
	randomLockKey     = "random:pool:v1:lock"
)

// GetRandom godoc
// @Summary      Random public content for the sidebar
// @Tags         Random
// @Produce      json
// @Param        limit query int false "Max results (1-20)" default(6)
// @Router       /random [get]
func (h *RandomHandler) GetRandom(c *gin.Context) {
	limit := randomDefault
	if raw := c.Query("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= randomMax {
			limit = n
		}
	}

	items := h.pool(c)
	rand.Shuffle(len(items), func(i, j int) { items[i], items[j] = items[j], items[i] })

	// The pool is cached globally, so the per-viewer content rule is applied
	// here rather than at build time: a thread whose author hid their forum
	// content must not surface in the sidebar just because it was cached while
	// the author was public.
	viewerID := httpx.AuthenticatedUserID(c)
	authorIDs := make([]string, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for i := range items {
		id := items[i].AuthorID
		if items[i].Type == "profile" {
			id = items[i].ID
		}
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		authorIDs = append(authorIDs, id)
	}
	if len(authorIDs) > 0 {
		visMap, err := privacy.ResolveProfileVisibilityBatch(h.db, viewerID, authorIDs)
		if err != nil {
			httpx.ServerError(c, "handler error", err)
			return
		}
		hidden := privacy.HiddenContentFrom(visMap, viewerID, func(c privacy.Config) privacy.Audience {
			return c.ThreadsVisibility
		})
		anon := privacy.AnonymousFrom(visMap, viewerID)
		kept := items[:0]
		for i := range items {
			if items[i].Type == "thread" && hidden[items[i].AuthorID] {
				continue
			}
			// An anonymous profile is absent from discovery entirely; its
			// content survives, but the identity on a card does not.
			if items[i].Type == "profile" {
				vis, ok := visMap[items[i].ID]
				if ok && (anon[items[i].ID] || !vis.AllowsFor(vis.Config.ProfileVisibility, viewerID, items[i].ID)) {
					continue
				}
			}
			if items[i].AuthorID != "" && anon[items[i].AuthorID] {
				items[i].Username = "anon"
				items[i].AvatarURL = nil
				items[i].PublicID = nil
				items[i].WallUserPublicID = nil
				items[i].AuthorID = ""
				items[i].Sublabel = "Аноним"
			}
			kept = append(kept, items[i])
		}
		items = kept
	}

	if len(items) > limit {
		items = items[:limit]
	}

	count := len(items)
	c.JSON(http.StatusOK, models.APIResponse{Success: true, Data: items, Count: &count})
}

// pool returns the cached candidate pool, refreshing it on a miss.
func (h *RandomHandler) pool(c *gin.Context) []randomItem {
	if h.redis == nil {
		return h.buildPool()
	}
	ctx := c.Request.Context()

	if raw, err := h.redis.Get(ctx, randomCacheKey).Result(); err == nil && raw != "" {
		var cached []randomItem
		if json.Unmarshal([]byte(raw), &cached) == nil && len(cached) > 0 {
			return cached
		}
	}

	// Miss: only one request refreshes (short lock); the rest build directly so
	// they still answer without waiting on a full scan.
	locked, err := h.redis.SetNX(ctx, randomLockKey, "1", randomLockTTL).Result()
	if err == nil && locked {
		defer h.redis.Del(ctx, randomLockKey)
		items := h.buildPool()
		if data, mErr := json.Marshal(items); mErr == nil {
			h.redis.Set(ctx, randomCacheKey, data, randomCacheTTL)
		}
		return items
	}
	return h.buildPool()
}

// buildPool runs the (expensive) random sampling once per refresh.
func (h *RandomHandler) buildPool() []randomItem {
	items := []randomItem{}
	items = append(items, h.randomThreads(randomPoolPerType)...)
	items = append(items, h.randomWallPosts(randomPoolPerType)...)
	items = append(items, h.randomProfiles(randomPoolPerType)...)
	items = append(items, h.randomWallComments(randomPoolPerType)...)
	items = append(items, h.randomGomosubs(randomPoolPerType)...)
	return items
}

func (h *RandomHandler) randomThreads(n int) []randomItem {
	rows, err := h.db.Query(`
		SELECT t.id, t.public_id, COALESCE(t.title, ''), COALESCE(t.content, ''), COALESCE(b.slug, ''), COALESCE(b.is_gomosub, false),
		       COALESCE(t.user_id::text, ''), t.image_url, t.image_urls, t.attachments
		FROM threads t
		LEFT JOIN boards b ON b.id = t.board_id
		WHERE t.channel_id IS NULL
		  AND NOT COALESCE(b.is_rules_board, false)
		  AND (t.board_id IS NULL OR COALESCE(b.visibility, 'public') <> 'private')
		ORDER BY random()
		LIMIT $1`, n)
	if err != nil {
		return nil
	}
	defer rows.Close()

	out := []randomItem{}
	for rows.Next() {
		var id, title, content, slug, authorID string
		var publicID *int64
		var isGomosub bool
		var imageURL sql.NullString
		var imageURLs, attachments []byte
		if err := rows.Scan(&id, &publicID, &title, &content, &slug, &isGomosub, &authorID, &imageURL, &imageURLs, &attachments); err != nil {
			continue
		}
		thumb, kind := mediaFromColumns(imageURL, imageURLs, attachments)
		label := title
		if strings.TrimSpace(label) == "" {
			label = truncate(content, 90)
		}
		if strings.TrimSpace(label) == "" && kind == "" {
			continue
		}
		label = placeholderFor(label, kind)
		sublabel := "тема"
		if slug != "" {
			if isGomosub {
				sublabel = "g/" + slug
			} else {
				sublabel = slug
			}
		}
		out = append(out, randomItem{
			Type: "thread", ID: id, PublicID: publicID, Label: label, Sublabel: sublabel,
			BoardSlug: slug, IsGomosub: isGomosub, AuthorID: authorID, ThumbURL: thumb, MediaKind: kind,
		})
	}
	return out
}

func (h *RandomHandler) randomWallPosts(n int) []randomItem {
	rows, err := h.db.Query(`
		SELECT p.id, p.public_id, COALESCE(p.user_id::text, ''), COALESCE(p.content, ''),
		       COALESCE(u.username, ''), COALESCE(u.is_anonymous, false),
		       p.image_url, p.attachments, ow.public_id, COALESCE(p.author_id::text, '')
		FROM profile_wall_posts p
		JOIN users u ON u.id = p.author_id
		LEFT JOIN users ow ON ow.id = p.user_id
		LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
		WHERE NOT COALESCE(ps.private_profile, false)
		  AND NOT COALESCE(ps.private_hide_wall, false)
		  AND NOT COALESCE(p.is_hidden, false)
		  AND u.username NOT LIKE '\_\_%'
		ORDER BY random()
		LIMIT $1`, n)
	if err != nil {
		return nil
	}
	defer rows.Close()

	out := []randomItem{}
	for rows.Next() {
		var id, wallUserID, content, username, authorID string
		var publicID, wallUserPublicID *int64
		var isAnonymous bool
		var imageURL sql.NullString
		var attachments []byte
		if err := rows.Scan(&id, &publicID, &wallUserID, &content, &username, &isAnonymous, &imageURL, &attachments, &wallUserPublicID, &authorID); err != nil {
			continue
		}
		thumb, kind := mediaFromColumns(imageURL, nil, attachments)
		label := truncate(content, 90)
		if strings.TrimSpace(label) == "" && kind == "" {
			continue
		}
		label = placeholderFor(label, kind)
		sublabel := "пост на стене"
		if isAnonymous {
			sublabel = "Аноним · пост"
			username = ""
			authorID = ""
		} else if username != "" {
			sublabel = "@" + username
		}
		out = append(out, randomItem{
			Type: "wall_post", ID: id, PublicID: publicID, Label: label,
			Sublabel: sublabel, WallUserID: wallUserID, WallUserPublicID: wallUserPublicID, Username: username,
			AuthorID: authorID, ThumbURL: thumb, MediaKind: kind,
		})
	}
	return out
}

func (h *RandomHandler) randomProfiles(n int) []randomItem {
	rows, err := h.db.Query(`
		// The pool is shared across viewers (Redis-cached), so per-viewer
	// filtering is impossible here: a hidden avatar is nulled for everyone,
	// including the owner and friends. Discoverability of the profile itself
	// is unaffected — only the photo is withheld.
	SELECT u.id, u.public_id, COALESCE(u.username, ''),
	       CASE WHEN COALESCE(ps.private_hide_avatar, false) THEN NULL ELSE u.avatar_url END
		FROM users u
		LEFT JOIN privacy_settings ps ON ps.user_id = u.id
		WHERE NOT COALESCE(ps.private_profile, false)
		  AND NOT COALESCE(u.is_anonymous, false)
		  AND u.id <> '00000000-0000-0000-0000-000000000000'
		  AND COALESCE(u.username, '') <> ''
		  AND u.username NOT LIKE '\_\_%'
		ORDER BY random()
		LIMIT $1`, n)
	if err != nil {
		return nil
	}
	defer rows.Close()

	out := []randomItem{}
	for rows.Next() {
		var id, username string
		var publicID *int64
		var avatar sql.NullString
		if err := rows.Scan(&id, &publicID, &username, &avatar); err != nil {
			continue
		}
		out = append(out, randomItem{
			Type: "profile", ID: id, PublicID: publicID, Label: username, Sublabel: "профиль",
			Username: username, AvatarURL: nullStringPtr(avatar),
		})
	}
	return out
}

func (h *RandomHandler) randomWallComments(n int) []randomItem {
	rows, err := h.db.Query(`
		SELECT c.id, COALESCE(c.post_id::text, ''), COALESCE(p.user_id::text, ''),
		       COALESCE(c.content, ''), COALESCE(u.username, ''), COALESCE(u.is_anonymous, false),
		       p.public_id, ow.public_id, COALESCE(c.user_id::text, '')
		FROM profile_wall_post_comments c
		JOIN profile_wall_posts p ON p.id = c.post_id
		JOIN users u ON u.id = c.user_id
		LEFT JOIN users ow ON ow.id = p.user_id
		LEFT JOIN privacy_settings ps ON ps.user_id = p.user_id
		WHERE NOT COALESCE(ps.private_profile, false)
		  AND NOT COALESCE(ps.private_hide_wall, false)
		  AND NOT COALESCE(p.is_hidden, false)
		  AND NOT COALESCE(c.is_deleted, false)
		  AND COALESCE(c.content, '') <> ''
		  AND u.username NOT LIKE '\_\_%'
		ORDER BY random()
		LIMIT $1`, n)
	if err != nil {
		return nil
	}
	defer rows.Close()

	out := []randomItem{}
	for rows.Next() {
		var id, postID, wallUserID, content, username, authorID string
		var postPublicID, wallUserPublicID *int64
		var isAnonymous bool
		if err := rows.Scan(&id, &postID, &wallUserID, &content, &username, &isAnonymous, &postPublicID, &wallUserPublicID, &authorID); err != nil {
			continue
		}
		sublabel := "комментарий"
		if isAnonymous {
			sublabel = "Аноним · комментарий"
			username = ""
			authorID = ""
		} else if username != "" {
			sublabel = "@" + username + " · комментарий"
		}
		out = append(out, randomItem{
			Type: "wall_comment", ID: id, Label: truncate(content, 90),
			Sublabel: sublabel, PostID: postID, PostPublicID: postPublicID,
			WallUserID: wallUserID, WallUserPublicID: wallUserPublicID, Username: username, AuthorID: authorID,
		})
	}
	return out
}

func (h *RandomHandler) randomGomosubs(n int) []randomItem {
	rows, err := h.db.Query(`
		SELECT id, slug, COALESCE(name, '')
		FROM boards
		WHERE is_gomosub = true AND visibility = 'public'
		ORDER BY random()
		LIMIT $1`, n)
	if err != nil {
		return nil
	}
	defer rows.Close()

	out := []randomItem{}
	for rows.Next() {
		var id, slug, name string
		if err := rows.Scan(&id, &slug, &name); err != nil {
			continue
		}
		out = append(out, randomItem{
			Type: "gomosub", ID: id, Label: "g/" + slug, Sublabel: name,
			BoardSlug: slug, IsGomosub: true,
		})
	}
	return out
}

// truncate keeps a random label short (runes, so Cyrillic counts correctly).
func truncate(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}

// mediaFromColumns picks the first media of a thread/post for the small square:
// a compressed preview key for images (falling back to the original URL), or the
// video poster. Rich `attachments` win over the legacy image columns.
func mediaFromColumns(imageURL sql.NullString, imageURLs, attachments []byte) (thumb, kind string) {
	if len(attachments) > 0 {
		var list []struct {
			URL    string `json:"url"`
			Type   string `json:"type"`
			Poster string `json:"poster"`
			Meta   *struct {
				PreviewKey string `json:"preview_key"`
			} `json:"meta"`
		}
		if err := json.Unmarshal(attachments, &list); err == nil {
			for _, a := range list {
				switch a.Type {
				case "image":
					key := a.URL
					if a.Meta != nil && a.Meta.PreviewKey != "" {
						key = a.Meta.PreviewKey
					}
					if key != "" {
						return key, "image"
					}
				case "video":
					// The poster is the video's still frame — a perfect square thumb.
					return a.Poster, "video"
				}
			}
		}
	}
	if len(imageURLs) > 0 {
		var urls []string
		if err := json.Unmarshal(imageURLs, &urls); err == nil && len(urls) > 0 && urls[0] != "" {
			return urls[0], "image"
		}
	}
	if imageURL.Valid && imageURL.String != "" {
		return imageURL.String, "image"
	}
	return "", ""
}

// placeholderFor substitutes «Фото.» / «Видео.» when an item has media but no
// text of its own.
func placeholderFor(label, kind string) string {
	if strings.TrimSpace(label) != "" || kind == "" {
		return label
	}
	if kind == "video" {
		return "Видео."
	}
	return "Фото."
}
