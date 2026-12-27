package profiles

import (
	"context"
	"database/sql"

	"github.com/gomo6/backend/internal/cache"
	"github.com/redis/go-redis/v9"
)

// InvalidateAuthorContentCaches clears every cached response that embeds this
// user's profile fields (username, display_name, nickname_emoji_id, avatar_url,
// flair) via a users JOIN: the user's own threads, their posts, the board
// thread lists they appear in, and every wall list/comment list that shows them
// as an author or commenter. The profile-scoped patterns in
// InvalidateCacheForProfile only match profiles* keys, so without this a
// profile edit would stay stale in cached threads/posts/board feeds until the
// data-cache TTL expires.
//
// Shared by the owner-facing profile editor and moderation profile edits so a
// moderated username/nickname change propagates everywhere immediately.
func InvalidateAuthorContentCaches(ctx context.Context, db *sql.DB, redisClient *redis.Client, userID string) {
	if redisClient == nil || db == nil || userID == "" {
		return
	}

	// The user's threads: invalidate the thread page, its post list, and the
	// board thread lists (including board_id=in.(...) feeds on the main page,
	// which the eq.-only patterns below can't match).
	rows, err := db.QueryContext(ctx,
		"SELECT id::text, COALESCE(board_id::text, '') FROM threads WHERE user_id = $1", userID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var threadID, boardID string
			if rows.Scan(&threadID, &boardID) != nil {
				continue
			}
			cache.InvalidateCacheForThreadInBoard(redisClient, threadID, boardID)
			if boardID != "" {
				// Cover board_id=in.(...) aggregate feeds (main page), not just
				// board_id=eq.<boardID> — the raw board id substring matches
				// both.
				cache.InvalidateByPattern(redisClient, "data:/api/v1/threads*"+boardID+"*")
			}
		}
	}

	// The user's posts: invalidate the post itself and its thread's post list.
	rows, err = db.QueryContext(ctx,
		"SELECT id::text, COALESCE(thread_id::text, '') FROM posts WHERE user_id = $1", userID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var postID, threadID string
			if rows.Scan(&postID, &threadID) != nil {
				continue
			}
			cache.InvalidateCacheForPost(redisClient, postID, threadID)
		}
	}

	// The user's wall posts on ANY wall (including other users' walls): the
	// wall list caches embed the author's profile fields via a users JOIN
	// (profile_wall.go LEFT JOIN users u ON u.id = p.author_id), so a change
	// here must also refresh every wall the user has posted on.
	rows, err = db.QueryContext(ctx,
		"SELECT DISTINCT user_id::text FROM profile_wall_posts WHERE author_id = $1", userID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var wallOwnerID string
			if rows.Scan(&wallOwnerID) != nil || wallOwnerID == "" {
				continue
			}
			cache.InvalidateCacheForProfileWall(redisClient, wallOwnerID)
		}
	}

	// The user's wall comments on any wall: comment lists embed the commenter's
	// profile fields the same way. Resolve the wall owner via the commented post.
	rows, err = db.QueryContext(ctx, `
		SELECT DISTINCT wp.user_id::text
		FROM profile_wall_post_comments c
		JOIN profile_wall_posts wp ON wp.id = c.post_id
		WHERE c.user_id = $1`, userID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var wallOwnerID string
			if rows.Scan(&wallOwnerID) != nil || wallOwnerID == "" {
				continue
			}
			cache.InvalidateCacheForProfileWall(redisClient, wallOwnerID)
		}
	}
}
