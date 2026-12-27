// Package authz centralizes platform role lookups against user_roles.
//
// The role predicate used to be copy-pasted across the websocket hub, the
// moderation queue, the drops/gifts admin paths, the upload gate and the route
// middlewares. Those copies already diverged (some check admin only, some
// moderator-or-admin, one ignored the query error). Any future role rename or
// new gate must not have to be repeated in eight places, so every call site goes
// through this package. Every function fails closed: an empty user id, a nil DB
// or a query error reports "no role" rather than granting access.
package authz

import (
	"context"
	"database/sql"
)

// Role names stored in user_roles.role.
//
// Intended hierarchy (flat in the DB, enforced per-endpoint):
// helper < moderator < curator < admin.
//   - helper: read-only moderation triage.
//   - moderator: content moderation actions.
//   - curator: everything a moderator does NOT cover but admin must not
//     babysit — award catalog management and grants (see IsAwardManager).
//   - admin: everything, including role grants.
const (
	RoleAdmin     = "admin"
	RoleModerator = "moderator"
	// RoleCurator manages the award catalog and grants (above moderator,
	// below admin). It confers no content-moderation powers.
	RoleCurator = "curator"
	// RoleHelper may READ the moderation surface (queue, user cards, activity
	// logs, audit log) but cannot act on anything.
	RoleHelper = "helper"
	// RoleUser is the default role carried by ordinary accounts. It grants no
	// moderation or administrative powers.
	RoleUser = "user"
)

// isModeratorQuery and isAdminQuery are constants — no user input ever reaches
// the SQL text, so the role names cannot be injected.
const (
	isModeratorQuery = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role IN ('moderator', 'admin'))`
	isAdminQuery     = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role = 'admin')`
	// isAwardManagerQuery covers the roles that may manage the award catalog
	// and hand out awards: curators plus admins. Moderators are deliberately
	// excluded — awards are a level above content moderation.
	isAwardManagerQuery = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role IN ('curator', 'admin'))`
	// isModerationReadQuery covers every role that may read the moderation
	// surface: helpers triage by reading, moderators/admins also act.
	isModerationReadQuery = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role IN ('helper', 'moderator', 'admin'))`
	// isStaffQuery covers every protected account: platform-staff roles
	// (helper/moderator/curator/admin) and the official service account
	// (users.is_service). Neither group may be edited or sanctioned by regular
	// moderators; the service account usually has no user_roles row at all.
	isStaffQuery = `SELECT EXISTS (
		SELECT 1 FROM users u
		WHERE u.id = $1
		  AND (
		    COALESCE(u.is_service, false)
		    OR EXISTS (
		      SELECT 1 FROM user_roles r
		      WHERE r.user_id = u.id AND r.role IN ('helper', 'moderator', 'curator', 'admin')
		    )
		  )
	)`
)

// IsModerator reports whether userID holds the platform moderator or admin role.
func IsModerator(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isModeratorQuery)
}

// HasModerationReadAccess reports whether userID may read the moderation
// surface (helper, moderator or admin).
func HasModerationReadAccess(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isModerationReadQuery)
}

// IsStaff reports whether userID is a protected platform account: a staff
// role (helper, moderator, curator or admin) or the official service account
// (users.is_service). Used to protect these accounts from moderation sanctions
// and profile rewrites, and to describe staff membership consistently.
func IsStaff(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isStaffQuery)
}

// IsStaffRole reports whether role is one of the platform-staff roles. It is a
// pure predicate over the closed role vocabulary — no database access.
func IsStaffRole(role string) bool {
	switch role {
	case RoleHelper, RoleModerator, RoleCurator, RoleAdmin:
		return true
	default:
		return false
	}
}

// IsAdmin reports whether userID holds the platform admin role.
func IsAdmin(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isAdminQuery)
}

// IsServiceAccount reports whether userID is the official notification
// account. Its messenger is cut off entirely and interactive login is refused;
// it operates only through the admin panel and server-side notifications.
func IsServiceAccount(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	if db == nil || userID == "" {
		return false, nil
	}
	var ok bool
	if err := db.QueryRowContext(ctx,
		`SELECT COALESCE(is_service, false) FROM users WHERE id = $1`, userID).Scan(&ok); err != nil {
		return false, err
	}
	return ok, nil
}

// IsAwardManager reports whether userID may manage awards (curator or admin).
func IsAwardManager(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isAwardManagerQuery)
}

func hasRole(ctx context.Context, db *sql.DB, userID, query string) (bool, error) {
	if db == nil || userID == "" {
		return false, nil
	}
	var ok bool
	if err := db.QueryRowContext(ctx, query, userID).Scan(&ok); err != nil {
		return false, err
	}
	return ok, nil
}
