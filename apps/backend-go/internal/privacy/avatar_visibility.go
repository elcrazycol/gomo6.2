package privacy

import (
	"database/sql"

	"github.com/gomo6/backend/internal/mediaurl"
)

// Avatar handling has three outcomes for a viewer, and every surface must pick
// the same one:
//
//  1. the real avatar            — avatar visibility permits the viewer;
//  2. the owner's public avatar  — the avatar itself is hidden, but the owner
//     uploaded a stand-in (`public_avatar_url`) for exactly this audience;
//  3. nothing                    — the *identity* is hidden (a block or
//     anonymous mode). A stand-in face there would re-link the content to the
//     person the owner hid everything from.
//
// A filtered private profile is NOT identity-level hiding: the page exists and
// its owner already chose the face strangers may see, so the public avatar
// replaces the hidden one there too.
//
// AvatarFor/AvatarReplacements are the single place that decides, so a new
// avatar-bearing surface cannot accidentally skip the fallback.

// identityHidden reports whether the target is absent as a person for the
// viewer: blocked, or anonymous mode. The owner chose the public avatar as the
// face strangers see, so a filtered private profile is not in this set.
func (v ProfileVisibility) identityHidden(viewerID, targetID string) bool {
	return v.Blocked || v.AnonymousFor(viewerID, targetID)
}

// hidesAvatar reports whether the avatar is hidden from the viewer specifically
// (avatar_visibility friends/nobody or the legacy private_hide_avatar).
func (v ProfileVisibility) hidesAvatar(viewerID, targetID string) bool {
	return v.HideAvatar || !v.AllowsFor(v.Config.AvatarVisibility, viewerID, targetID)
}

// PublicAvatar returns the owner's stand-in avatar for viewers the real avatar
// is hidden from, or nil when none is set. The stored value is a media key;
// anything that is not safe stored media is dropped here as well as on write,
// because the generic privacy_settings CRUD can write this blob directly.
func (v ProfileVisibility) PublicAvatar() *string {
	key := v.Config.PublicAvatarURL
	if key == "" || !mediaurl.IsAllowed(key) {
		return nil
	}
	return &key
}

// AvatarFor returns the avatar URL to serve for targetID to viewerID.
//
// real is the stored avatar_url (nil when the row has none). The returned
// pointer is safe to assign straight into a response field.
func (v ProfileVisibility) AvatarFor(viewerID, targetID string, real *string) *string {
	if real == nil {
		return nil
	}
	if viewerID != "" && viewerID == targetID {
		// The owner always sees their own avatar.
		return real
	}
	if v.identityHidden(viewerID, targetID) {
		return nil
	}
	if v.Filter || v.hidesAvatar(viewerID, targetID) {
		// Private profile (page filtered) or hidden avatar: strangers get the
		// face the owner uploaded for them, if any.
		return v.PublicAvatar()
	}
	return real
}

// AvatarReplacements resolves, for every target whose avatar the viewer may not
// see, the URL to serve in its place: the owner's public avatar, or nil when
// they have none. Targets absent from the result keep their real avatar.
//
// The map is presence-sensitive: `repl, hidden := m[id]` distinguishes "not
// hidden" from "hidden, nothing to show".
func AvatarReplacements(db *sql.DB, viewerID string, targetIDs []string) (map[string]*string, error) {
	vis, err := ResolveProfileVisibilityBatch(db, viewerID, targetIDs)
	if err != nil {
		return nil, err
	}
	replacements := make(map[string]*string, len(targetIDs))
	for id, v := range vis {
		if id == viewerID {
			continue
		}
		if v.identityHidden(viewerID, id) {
			replacements[id] = nil
			continue
		}
		if v.Filter || v.hidesAvatar(viewerID, id) {
			replacements[id] = v.PublicAvatar()
		}
	}
	return replacements, nil
}

// HiddenAvatarIDs resolves, in at most two queries, the subset of targetIDs
// whose avatar must not be served to viewerID at all. It is the boolean form of
// AvatarReplacements and exists for callers that only need the decision.
//
// The author's private_hide_avatar applies on public AND private profiles
// alike: the avatar is visible only to the author themselves and to mutual
// friends. Everyone else — including guests — must not receive it, on any
// surface (profiles, feeds, walls, likes, search, previews, member lists).
//
// Fail-closed: a resolution error is returned and the caller must abort rather
// than serve unfiltered rows (same contract as the profile list endpoints,
// which 500 when the visibility load fails).
func HiddenAvatarIDs(db *sql.DB, viewerID string, targetIDs []string) (map[string]bool, error) {
	replacements, err := AvatarReplacements(db, viewerID, targetIDs)
	if err != nil {
		return nil, err
	}
	hidden := make(map[string]bool, len(replacements))
	for id := range replacements {
		hidden[id] = true
	}
	return hidden, nil
}

// StripHiddenAvatars replaces the entries of avatars (parallel to userIDs) that
// viewerID may not see: the owner's public avatar when one is set, nil
// otherwise. Only ids that actually carry an avatar trigger the visibility
// lookup, so an all-avatarless page issues no extra queries. Fail-closed: a
// resolution error is returned and the caller must abort rather than serve
// unfiltered rows.
func StripHiddenAvatars(db *sql.DB, viewerID string, userIDs []string, avatars []*string) error {
	var ids []string
	seen := make(map[string]struct{}, len(userIDs))
	for i, id := range userIDs {
		if i >= len(avatars) || avatars[i] == nil {
			continue
		}
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	replacements, err := AvatarReplacements(db, viewerID, ids)
	if err != nil {
		return err
	}
	for i, id := range userIDs {
		if i >= len(avatars) {
			continue
		}
		if replacement, hidden := replacements[id]; hidden {
			avatars[i] = replacement
		}
	}
	return nil
}
