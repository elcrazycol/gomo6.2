// Package tags holds topic-tag normalisation and the DB write helpers shared
// by the thread composer and the admin review surface.
package tags

import (
	"database/sql"
	"strconv"
	"strings"
	"unicode"
)

const (
	MaxPerThread = 5
	maxSlugRunes = 32
	maxNameRunes = 40

	StatusTrusted  = "trusted"
	StatusPending  = "pending"
	StatusAlias    = "alias"
	StatusRejected = "rejected"
)

// TagInfo is the wire shape of a tag attached to a thread (or listed in the
// dictionary). Status is one of the Status* constants.
type TagInfo struct {
	ID     string `json:"id"`
	Slug   string `json:"slug"`
	Name   string `json:"name"`
	Status string `json:"status"`
}

// Display cleans the human-readable label: trims, drops leading '#',
// collapses whitespace and caps the length. Keeps the user's casing.
func Display(raw string) string {
	s := strings.TrimSpace(raw)
	for strings.HasPrefix(s, "#") {
		s = strings.TrimSpace(strings.TrimPrefix(s, "#"))
	}
	s = strings.Join(strings.Fields(s), " ")
	runes := []rune(s)
	if len(runes) > maxNameRunes {
		runes = runes[:maxNameRunes]
	}
	return strings.TrimSpace(string(runes))
}

// Normalize turns any user spelling into the canonical comparison key:
// lowercase, ё → е, every run of non letter/digit characters becomes a single
// hyphen, leading/trailing hyphens dropped, capped at 32 runes. Case, '#' and
// spacing variants therefore collapse to one slug — which is what makes a
// rejected tag also block its "видоизменения".
func Normalize(raw string) string {
	s := strings.TrimSpace(raw)
	for strings.HasPrefix(s, "#") {
		s = strings.TrimSpace(strings.TrimPrefix(s, "#"))
	}
	s = strings.ToLower(s)
	var b strings.Builder
	lastDash := false
	count := 0
	for _, r := range s {
		if r == 'ё' {
			r = 'е'
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			if count >= maxSlugRunes {
				break
			}
			b.WriteRune(r)
			count++
			lastDash = false
			continue
		}
		if !lastDash && count > 0 {
			b.WriteByte('-')
			lastDash = true
		}
	}
	return strings.TrimRight(b.String(), "-")
}

// cleaned returns the unique display labels (at most MaxPerThread) whose
// normalised slug is non-empty, preserving input order.
func cleaned(raw []string) []struct{ slug, name string } {
	out := make([]struct{ slug, name string }, 0, len(raw))
	seen := make(map[string]struct{}, len(raw))
	for _, r := range raw {
		slug := Normalize(r)
		name := Display(r)
		if slug == "" || name == "" {
			continue
		}
		if _, dup := seen[slug]; dup {
			continue
		}
		seen[slug] = struct{}{}
		out = append(out, struct{ slug, name string }{slug, name})
		if len(out) >= MaxPerThread {
			break
		}
	}
	return out
}

// execer is satisfied by *sql.DB and *sql.Tx.
type execer interface {
	Exec(query string, args ...interface{}) (sql.Result, error)
}

// ResolveTx makes sure a tag with the given raw spelling exists and returns
// the tag it resolves to. Unknown tags are created as pending; aliases follow
// their target; rejected tags resolve to nil (not attachable).
func resolveTx(tx *sql.Tx, userID, rawSlug, rawName string) (*TagInfo, error) {
	slug := rawSlug
	for depth := 0; depth < 5; depth++ {
		var t TagInfo
		var merged sql.NullString
		err := tx.QueryRow(
			`SELECT id, slug, name, status, merged_into FROM tags WHERE slug = $1`, slug,
		).Scan(&t.ID, &t.Slug, &t.Name, &t.Status, &merged)
		if err == sql.ErrNoRows {
			if _, err := tx.Exec(
				`INSERT INTO tags (slug, name, status, created_by) VALUES ($1, $2, 'pending', $3)
				 ON CONFLICT (slug) DO NOTHING`,
				slug, rawName, userID,
			); err != nil {
				return nil, err
			}
			continue
		}
		if err != nil {
			return nil, err
		}
		switch t.Status {
		case StatusRejected:
			return nil, nil
		case StatusAlias:
			if !merged.Valid || merged.String == "" {
				return nil, nil
			}
			// Follow the alias pointer to the target row.
			var targetSlug string
			if err := tx.QueryRow(`SELECT slug FROM tags WHERE id = $1`, merged.String).Scan(&targetSlug); err != nil {
				if err == sql.ErrNoRows {
					return nil, nil
				}
				return nil, err
			}
			slug = targetSlug
			continue
		default:
			return &t, nil
		}
	}
	return nil, nil
}

// AttachTx resolves each raw tag (normalised, deduped, capped) and links it to
// the thread inside the caller's transaction. Newly seen tags are created as
// pending. Rejected tags are silently skipped. Returns the attached tags in
// input order.
func AttachTx(tx *sql.Tx, threadID, userID string, raw []string) ([]TagInfo, error) {
	items := cleaned(raw)
	attached := make([]TagInfo, 0, len(items))
	for _, item := range items {
		tag, err := resolveTx(tx, userID, item.slug, item.name)
		if err != nil {
			return nil, err
		}
		if tag == nil {
			continue
		}
		if _, err := tx.Exec(
			`INSERT INTO thread_tags (thread_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
			threadID, tag.ID,
		); err != nil {
			return nil, err
		}
		attached = append(attached, *tag)
	}
	return attached, nil
}

// RefreshThreadCaches rewrites threads.tags->'topic_tags' for the given thread
// ids from the relational tables. Call it after any tag attachment/status
// change so feed and thread reads stay in sync. An empty list is a no-op.
func RefreshThreadCaches(db execer, threadIDs []string) error {
	if len(threadIDs) == 0 {
		return nil
	}
	placeholders := make([]string, 0, len(threadIDs))
	args := make([]interface{}, 0, len(threadIDs))
	for i, id := range threadIDs {
		placeholders = append(placeholders, "$"+strconv.Itoa(i+1))
		args = append(args, id)
	}
	query := `
		UPDATE threads t
		SET tags = COALESCE(CASE WHEN jsonb_typeof(t.tags) = 'object' THEN t.tags ELSE '{}'::jsonb END, '{}'::jsonb)
		        || jsonb_build_object('topic_tags', COALESCE((
			SELECT jsonb_agg(jsonb_build_object(
				'id', tg.id, 'slug', tg.slug, 'name', tg.name, 'status', tg.status
			) ORDER BY tt.created_at, tg.name)
			FROM thread_tags tt
			JOIN tags tg ON tg.id = tt.tag_id
			WHERE tt.thread_id = t.id
		), '[]'::jsonb))
		WHERE t.id IN (` + strings.Join(placeholders, ",") + `)`
	_, err := db.Exec(query, args...)
	return err
}

// RefreshSingleThreadCache is the one-thread convenience wrapper.
func RefreshSingleThreadCache(db execer, threadID string) error {
	return RefreshThreadCaches(db, []string{threadID})
}
