package handlers

import (
	"database/sql"

	"github.com/gomo6/backend/internal/channelaccess"
	"github.com/gomo6/backend/internal/privacy"
)

// canViewThreadForUser reports whether viewerID may read the given thread via
// the same gates as GET /threads/:id: board visibility (private GomoSub =
// owner/member), channel read access (channelaccess.CanReadChannel), and the
// author's profile privacy (threads_visibility + blocks). It is used by the
// favorites/history surfaces so a stored UUID cannot bypass privacy. Fails
// closed on DB errors.
func canViewThreadForUser(db *sql.DB, viewerID, threadID string) (bool, error) {
	if db == nil || viewerID == "" || threadID == "" {
		return false, nil
	}
	var authorID, boardID, channelID, boardVisibility, boardOwner sql.NullString
	err := db.QueryRow(`
		SELECT t.user_id::text, t.board_id::text, t.channel_id::text,
		       b.visibility, b.owner_id::text
		FROM threads t
		LEFT JOIN boards b ON b.id = t.board_id
		WHERE t.id = $1`, threadID).Scan(
		&authorID, &boardID, &channelID, &boardVisibility, &boardOwner,
	)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	if boardID.Valid && boardID.String != "" && boardVisibility.String == "private" {
		if boardOwner.String != viewerID {
			var member bool
			if err := db.QueryRow(`
				SELECT EXISTS(SELECT 1 FROM gomosub_memberships
				              WHERE board_id = $1 AND user_id = $2)`,
				boardID.String, viewerID).Scan(&member); err != nil {
				return false, err
			}
			if !member {
				return false, nil
			}
		}
	}

	if channelID.Valid && channelID.String != "" {
		ok, err := channelaccess.CanReadChannel(db, viewerID, channelID.String)
		if err != nil {
			return false, err
		}
		if !ok {
			return false, nil
		}
	}

	if authorID.Valid && authorID.String != "" && authorID.String != viewerID {
		visMap, err := privacy.ResolveProfileVisibilityBatch(db, viewerID, []string{authorID.String})
		if err != nil {
			return false, err
		}
		if vis, ok := visMap[authorID.String]; ok {
			if vis.Blocked || !vis.AllowsFor(vis.Config.ThreadsVisibility, viewerID, authorID.String) {
				return false, nil
			}
		}
	}
	return true, nil
}

// canViewWallPostForUser reports whether viewerID may read the given wall post
// via the same gates as the wall read path: the wall owner's visibility rule
// (privacy.CanViewWall: public/visible wall, mutual friends for friends-only,
// never for nobody/blocked) and blocks held by the author/wall owner. Fails
// closed on DB errors.
func canViewWallPostForUser(db *sql.DB, viewerID, postID string) (bool, error) {
	if db == nil || viewerID == "" || postID == "" {
		return false, nil
	}
	var ownerID, authorID sql.NullString
	err := db.QueryRow(`
		SELECT p.user_id::text, p.author_id::text
		FROM profile_wall_posts p WHERE p.id = $1`, postID).Scan(&ownerID, &authorID)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !ownerID.Valid || ownerID.String == "" {
		return false, nil
	}

	ids := []string{ownerID.String}
	if authorID.Valid && authorID.String != "" && authorID.String != ownerID.String {
		ids = append(ids, authorID.String)
	}
	visMap, err := privacy.ResolveProfileVisibilityBatch(db, viewerID, ids)
	if err != nil {
		return false, err
	}
	for _, id := range ids {
		if vis, ok := visMap[id]; ok && vis.Blocked {
			return false, nil
		}
	}

	visible, err := privacy.CanViewWall(db, viewerID, ownerID.String)
	if err != nil {
		return false, err
	}
	return visible, nil
}
