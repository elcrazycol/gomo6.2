package privacy

import (
	"context"
	"database/sql"
	"errors"

	"github.com/gomo6/backend/internal/authz"
	"github.com/lib/pq"
)

// ProfileVisibility is the resolved visibility decision for one target profile
// as seen by a specific viewer. It is the batched form of the two checks
// GET /api/v1/profiles used to run per row: ShouldFilterPrivateProfile plus the
// public-profile avatar/stats toggles. ResolveProfileVisibilityBatch produces it
// with a bounded number of queries instead of O(rows).
type ProfileVisibility struct {
	// Filter means the viewer may not see the profile's content at all: a
	// private profile viewed by a non-friend (anonymous viewers are never
	// friends), with the owner exempt. Bio, counters, online status and
	// last_seen are stripped by the caller.
	Filter bool
	// HideAvatar means avatar_url/background_url must be stripped: a private
	// profile with private_hide_avatar, or a public profile with the toggle set
	// and the viewer neither the owner nor a mutual friend.
	HideAvatar bool
	// HideStats means the counters and online/last_seen must be stripped: a
	// public profile with private_hide_stats and the viewer neither the owner
	// nor a mutual friend.
	HideStats bool
	// HidePresence means is_online/last_seen must be stripped because the owner
	// turned show_online_status off (or the profile itself is filtered). The
	// owner always sees their own presence. This is the batch form of the
	// toggle that used to be enforced only by /users/:id/status.
	HidePresence bool
	// Blocked means the TARGET blocked the viewer. It is the strongest form of
	// hiding: everything the profile carries (avatar, background, bio,
	// counters, presence, all content) is stripped, and the viewer must not
	// learn that a block is the reason. Implies Filter, HideAvatar, HideStats.
	Blocked bool
	// BlockedByMe means the VIEWER blocked the target. It changes nothing about
	// what the viewer may read (as in Telegram) — it only drives the
	// «Разблокировать» affordance.
	BlockedByMe bool
	// Config is the v2 privacy configuration (audiences, anonymous mode,
	// search/policy switches). It is loaded in the same batch so every caller
	// can answer the per-field question without another round trip.
	Config Config
	// IsFriend reports whether viewer and target are mutual friends.
	IsFriend bool
	// ShowDropsBalance reports whether the drops balance may be displayed to
	// this viewer (owner always sees their own; others follow drops_visibility).
	ShowDropsBalance bool
	// StaffView is true when the viewer holds a moderation role and at least
	// one target is anonymous or hides its profile from everyone. Staff must
	// still identify anonymous authors (moderation), so the redaction and the
	// profile 404 are skipped for them.
	StaffView bool
}

// privacySettingsBatchQuery loads the three visibility flags the profile list
// needs for every target at once, plus the two block directions between the
// viewer and the target. It selects from users (LEFT JOIN privacy_settings) so
// a target WITHOUT a privacy_settings row is still present in the result and
// its block state is not silently lost — the previous privacy_settings-only
// query could not see a block against a default-settings profile.
//
// Missing settings mean "public, nothing hidden", exactly like GetSettings.
// The explicit ::uuid[] cast keeps lib/pq's text array encoding comparable with
// the uuid column (same pattern as the emoji resolver's $1::uuid[]). The
// viewer is NULLIF($2, ”)::uuid so guests bind SQL NULL instead of an invalid
// empty uuid, and NULL never matches a block row.
const privacySettingsBatchQuery = `SELECT u.id::text, COALESCE(ps.private_profile, false),
	       COALESCE(ps.private_hide_avatar, false), COALESCE(ps.private_hide_stats, false),
	       COALESCE(ps.show_online_status, true),
	       COALESCE(ps.preset, 'public'), COALESCE(ps.anonymous_mode, false),
	       COALESCE(ps.visibility, '{}'::jsonb),
	       EXISTS (SELECT 1 FROM user_blocks b WHERE b.blocker_id = u.id AND b.blocked_id = NULLIF($2, '')::uuid),
	       EXISTS (SELECT 1 FROM user_blocks b WHERE b.blocker_id = NULLIF($2, '')::uuid AND b.blocked_id = u.id)
	FROM users u
	LEFT JOIN privacy_settings ps ON ps.user_id = u.id
	WHERE u.id = ANY($1::uuid[])`

// mutualFriendBatchQuery returns the (viewer, target) friendship pairs for the
// targets that need a friend check. friendships enforces user1_id < user2_id,
// so at most one branch of the OR can match per target; the OR keeps the query
// correct even if that CHECK is ever dropped.
const mutualFriendBatchQuery = `SELECT user1_id::text, user2_id::text FROM friendships
	WHERE (user1_id = $1::uuid AND user2_id = ANY($2::uuid[]))
	   OR (user2_id = $1::uuid AND user1_id = ANY($2::uuid[]))`

// ResolveProfileVisibilityBatch resolves ProfileVisibility for every target in
// a single pass, issuing at most two queries regardless of how many targets the
// page contains:
//
//  1. one privacy_settings read for all targets, and
//  2. one friendships read, only for the targets that actually need a mutual-
//     friend check (a private profile or an avatar/stats toggle seen by a
//     signed-in non-owner).
//
// This replaces the per-row GetSettings/IsMutualFriend pair that made
// GET /api/v1/profiles do up to two round trips per row — the N+1 that
// dominated the endpoint's p95 on cache misses.
//
// An empty viewerID is an anonymous visitor: never the owner, never a friend,
// so private profiles are filtered and the public toggles apply.
//
// It returns an error only for real DB failures. Callers must fail closed (not
// serve any row with its sensitive fields) rather than continue, which is what
// the old per-row loop did on error.
func ResolveProfileVisibilityBatch(db *sql.DB, viewerID string, targetIDs []string) (map[string]ProfileVisibility, error) {
	visibility := make(map[string]ProfileVisibility, len(targetIDs))
	if db == nil {
		return nil, errors.New("privacy: nil db")
	}

	unique := make([]string, 0, len(targetIDs))
	seen := make(map[string]struct{}, len(targetIDs))
	for _, id := range targetIDs {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return visibility, nil
	}

	settings, err := loadVisibilitySettings(db, unique, viewerID)
	if err != nil {
		return nil, err
	}
	// A target absent from the result (e.g. a synthetic id in tests, or a row
	// deleted between the two queries) uses the same defaults as a missing
	// privacy_settings row: public, presence visible.
	for _, id := range unique {
		if _, ok := settings[id]; !ok {
			settings[id] = visibilityRow{ShowOnlineStatus: true}
		}
	}

	// Parse the v2 config first (folding legacy flags when the visibility JSON
	// predates v2) so the friendship requirement follows the real audiences.
	for _, id := range unique {
		row := settings[id]
		row.Config = parseConfigWithLegacy(row.Preset, row.Anonymous, row.VisibilityRaw, row.Settings, row.ShowOnlineStatus)
		settings[id] = row
	}

	// Only the targets whose decision depends on a friendship need the second
	// query. The owner branch is handled without one.
	needsFriend := make([]string, 0, len(unique))
	for _, id := range unique {
		if viewerID == "" || viewerID == id {
			continue
		}
		row := settings[id]
		if row.Blocked {
			// A blocked viewer never needs the friendship check: the decision is
			// already the strongest possible hide.
			continue
		}
		cfg := row.Config
		if cfg.HasFriendsAudience() ||
			cfg.ProfileVisibility == AudienceFriends || cfg.AvatarVisibility == AudienceFriends ||
			cfg.CountersVisibility == AudienceFriends || cfg.StatsVisibility == AudienceFriends ||
			cfg.OnlineVisibility == AudienceFriends || cfg.LastSeenVisibility == AudienceFriends ||
			cfg.WallVisibility == AudienceFriends || cfg.ThreadsVisibility == AudienceFriends ||
			cfg.GiftsVisibility == AudienceFriends || cfg.AchievementsVisibility == AudienceFriends ||
			cfg.FriendsVisibility == AudienceFriends {
			needsFriend = append(needsFriend, id)
		}
	}

	friends := map[string]bool{}
	if len(needsFriend) > 0 {
		friends, err = loadMutualFriendTargets(db, viewerID, needsFriend)
		if err != nil {
			return nil, err
		}
	}

	for _, id := range unique {
		row := settings[id]
		cfg := row.Config
		blockedByMe := row.BlockedByMe
		if viewerID != "" && viewerID == id {
			// The owner always sees everything, even on a private profile.
			visibility[id] = ProfileVisibility{Config: cfg, IsFriend: true, BlockedByMe: blockedByMe, ShowDropsBalance: true}
			continue
		}
		isFriend := friends[id]
		isGuest := viewerID == ""
		v := ProfileVisibility{Config: cfg, IsFriend: isFriend, BlockedByMe: blockedByMe}
		if row.Blocked {
			// The target blocked the viewer: Telegram's "empty account" rule.
			// The whole profile is hidden, and the viewer receives no hint about
			// why — no Flag, no label. BlockedByMe is false by definition (a
			// self-block is impossible).
			v.Blocked = true
			v.Filter = true
			v.HideAvatar = true
			v.HideStats = true
			v.HidePresence = true
			visibility[id] = v
			continue
		}
		// Every field is independent (privacy v2): private_profile does NOT
		// override a field whose own audience allows this viewer.
		v.Filter = !Allows(cfg.ProfileVisibility, false, isFriend, isGuest)
		v.HideAvatar = !Allows(cfg.AvatarVisibility, false, isFriend, isGuest)
		v.HideStats = !Allows(cfg.CountersVisibility, false, isFriend, isGuest)
		v.HidePresence = !Allows(cfg.OnlineVisibility, false, isFriend, isGuest)
		v.ShowDropsBalance = Allows(cfg.DropsVisibility, false, isFriend, isGuest)
		visibility[id] = v
	}

	// Anonymous authors stay identifiable to staff (moderation), not to the
	// public. The role read is skipped entirely unless a target actually needs
	// it, so ordinary pages never pay for the extra query.
	if viewerID != "" {
		needsStaff := false
		for _, id := range unique {
			cfg := visibility[id].Config
			if cfg.Anonymous || cfg.ProfileVisibility == AudienceNobody {
				needsStaff = true
				break
			}
		}
		if needsStaff {
			if staff, err := authz.HasModerationReadAccess(context.Background(), db, viewerID); err == nil && staff {
				for id, v := range visibility {
					v.StaffView = true
					visibility[id] = v
				}
			}
		}
	}

	return visibility, nil
}

// visibilityRow is one target's privacy flags plus the block state between the
// target and the viewer. Embedded Settings keeps the decision code readable.
type visibilityRow struct {
	Settings
	ShowOnlineStatus bool
	Preset           string
	Anonymous        bool
	VisibilityRaw    []byte
	Config           Config
	Blocked          bool
	BlockedByMe      bool
}

// loadVisibilitySettings reads the visibility and block flags of every target
// in one query. A target with no privacy_settings row is still present (the
// query selects from users) with the defaults and its real block state.
func loadVisibilitySettings(db *sql.DB, targetIDs []string, viewerID string) (map[string]visibilityRow, error) {
	rows, err := db.Query(privacySettingsBatchQuery, pq.Array(targetIDs), viewerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	settings := make(map[string]visibilityRow, len(targetIDs))
	for rows.Next() {
		var id string
		var row visibilityRow
		if err := rows.Scan(&id, &row.PrivateProfile, &row.PrivateHideAvatar, &row.PrivateHideStats, &row.ShowOnlineStatus, &row.Preset, &row.Anonymous, &row.VisibilityRaw, &row.Blocked, &row.BlockedByMe); err != nil {
			return nil, err
		}
		row.Config = parseConfigWithLegacy(row.Preset, row.Anonymous, row.VisibilityRaw, row.Settings, row.ShowOnlineStatus)
		settings[id] = row
	}
	return settings, rows.Err()
}

// loadMutualFriendTargets returns the subset of targetIDs the viewer is in a
// friendship with, using a single query. It reports the ids as strings so the
// caller can index its map with the same ids it passed in.
func loadMutualFriendTargets(db *sql.DB, viewerID string, targetIDs []string) (map[string]bool, error) {
	rows, err := db.Query(mutualFriendBatchQuery, viewerID, pq.Array(targetIDs))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	friends := make(map[string]bool, len(targetIDs))
	for rows.Next() {
		var a, b string
		if err := rows.Scan(&a, &b); err != nil {
			return nil, err
		}
		// The pair is (viewer, target); keep the side that is not the viewer.
		if a == viewerID {
			friends[b] = true
		} else {
			friends[a] = true
		}
	}
	return friends, rows.Err()
}

// ContentHiddenIDs resolves the subset of targetIDs whose forum content
// (threads and posts) must not be shown to viewerID. It is the batched form of
// CanViewUserContent and is meant for list endpoints (threads, posts, feed,
// search, random) that scan rows first and must drop hidden authors before
// returning the page.
//
// A target is hidden when:
//   - the target blocked the viewer, or
//   - the target has private_profile=true AND private_hide_threads=true and the
//     viewer is neither the owner nor a mutual friend.
//
// An empty viewerID (guest) is never the owner or a friend, so guests only see
// content whose author left private_hide_threads off. Fail-closed: a DB error
// is returned and the caller must not serve the page unfiltered.
func ContentHiddenIDs(db *sql.DB, viewerID string, targetIDs []string) (map[string]bool, error) {
	return contentHiddenIDs(db, viewerID, targetIDs, func(c Config) Audience { return c.ThreadsVisibility })
}

// ReplyHiddenIDs is the post/reply variant: it uses replies_visibility so an
// owner can keep threads public while hiding their replies.
func ReplyHiddenIDs(db *sql.DB, viewerID string, targetIDs []string) (map[string]bool, error) {
	return contentHiddenIDs(db, viewerID, targetIDs, func(c Config) Audience { return c.RepliesVisibility })
}

func contentHiddenIDs(db *sql.DB, viewerID string, targetIDs []string, audience func(Config) Audience) (map[string]bool, error) {
	if db == nil || len(targetIDs) == 0 {
		return map[string]bool{}, nil
	}
	visMap, err := ResolveProfileVisibilityBatch(db, viewerID, targetIDs)
	if err != nil {
		return nil, err
	}
	return HiddenContentFrom(visMap, viewerID, audience), nil
}

// HiddenContentFrom is the pure form of ContentHiddenIDs for callers that
// already resolved the visibility map (the content handlers use the same map
// to redact anonymous authors, so they need only one query).
func HiddenContentFrom(visMap map[string]ProfileVisibility, viewerID string, audience func(Config) Audience) map[string]bool {
	hidden := make(map[string]bool, len(visMap))
	for id, vis := range visMap {
		if vis.Blocked || !vis.AllowsFor(audience(vis.Config), viewerID, id) {
			hidden[id] = true
		}
	}
	return hidden
}

// AnonymousFrom returns the subset of targets whose identity must be redacted
// to "anon" for this viewer.
func AnonymousFrom(visMap map[string]ProfileVisibility, viewerID string) map[string]bool {
	anon := make(map[string]bool, len(visMap))
	for id, vis := range visMap {
		if vis.AnonymousFor(viewerID, id) {
			anon[id] = true
		}
	}
	return anon
}

// StripHiddenPresence clears the `online` entries (parallel to userIDs) whose
// presence the viewer may not see: a private profile filtered for a
// non-friend, a profile that hid its stats, a target that blocked the viewer,
// or a user who disabled show_online_status. Only non-nil entries are touched.
// Fail-closed: a resolution error is returned and the caller must abort.
func StripHiddenPresence(db *sql.DB, viewerID string, userIDs []string, online []*bool) error {
	if len(userIDs) == 0 {
		return nil
	}
	// Callers often hand us rows that are already offline. There is nothing to
	// hide then, so skip both queries entirely (this also keeps the common
	// friends-list read to a single round trip).
	anyVisible := false
	for _, v := range online {
		if v != nil && *v {
			anyVisible = true
			break
		}
	}
	if !anyVisible {
		return nil
	}
	vis, err := ResolveProfileVisibilityBatch(db, viewerID, userIDs)
	if err != nil {
		return err
	}
	for i, id := range userIDs {
		if i >= len(online) || online[i] == nil {
			continue
		}
		v := vis[id]
		if v.Blocked || v.AnonymousFor(viewerID, id) ||
			!v.AllowsFor(v.Config.OnlineVisibility, viewerID, id) {
			*online[i] = false
		}
	}
	return nil
}
