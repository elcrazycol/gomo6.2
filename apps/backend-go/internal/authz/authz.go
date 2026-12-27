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
// helper < moderator < curator < developer < admin.
//   - helper: read-only moderation triage.
//   - moderator: content moderation actions; handles contact-admin tickets.
//   - curator: everything a moderator does NOT cover but admin must not
//     babysit — award catalog management and grants (see IsAwardManager).
//   - developer: bug-ticket triage (bug reports) plus higher-staff ticket
//     actions (reopen closed tickets). Grants no admin powers.
//   - admin: everything, including role grants.
const (
	RoleAdmin     = "admin"
	RoleDeveloper = "developer"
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
	isDeveloperQuery = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role = 'developer')`
	// isAwardManagerQuery covers the roles that may manage the award catalog
	// and hand out awards: curators plus admins. Moderators are deliberately
	// excluded — awards are a level above content moderation.
	isAwardManagerQuery = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role IN ('curator', 'admin'))`
	// isModerationReadQuery covers every role that may read the moderation
	// surface: helpers triage by reading, moderators/admins also act.
	isModerationReadQuery = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role IN ('helper', 'moderator', 'admin'))`
	// isAdminTicketStaffQuery covers the roles that may work contact-admin
	// tickets ("модератор и выше"): moderator, curator, developer, admin.
	isAdminTicketStaffQuery = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role IN ('moderator', 'curator', 'developer', 'admin'))`
	// isBugTicketStaffQuery covers bug tickets only: developer and admin.
	isBugTicketStaffQuery = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role IN ('developer', 'admin'))`
	// isTicketReopenQuery covers the higher staff roles allowed to reopen a
	// closed ticket: developer and admin.
	isTicketReopenQuery = `SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = $1 AND role IN ('developer', 'admin'))`
	// isStaffQuery covers every protected account: platform-staff roles
	// (helper/moderator/curator/developer/admin) and the official service account
	// (users.is_service). Neither group may be edited or sanctioned by regular
	// moderators; the service account usually has no user_roles row at all.
	isStaffQuery = `SELECT EXISTS (
		SELECT 1 FROM users u
		WHERE u.id = $1
		  AND (
		    COALESCE(u.is_service, false)
		    OR EXISTS (
		      SELECT 1 FROM user_roles r
		      WHERE r.user_id = u.id AND r.role IN ('helper', 'moderator', 'curator', 'developer', 'admin')
		    )
		  )
	)`
)

// RoleSet is a resolved snapshot of one user's platform roles.
type RoleSet struct {
	Admin     bool
	Developer bool
	Curator   bool
	Moderator bool
	Helper    bool
}

// CanModerate reports whether the roles allow content-moderation actions.
func (r RoleSet) CanModerate() bool { return r.Moderator || r.Admin }

// CanReadModeration reports whether the roles may read the moderation surface
// (queue, user cards, activity, audit log).
func (r RoleSet) CanReadModeration() bool { return r.Helper || r.CanModerate() }

// CanAccessAdminTickets reports whether the roles may work contact-admin
// tickets: moderator and above (moderator, curator, developer, admin).
func (r RoleSet) CanAccessAdminTickets() bool {
	return r.Moderator || r.Curator || r.Developer || r.Admin
}

// CanAccessBugTickets reports whether the roles may work bug tickets:
// developer or admin only.
func (r RoleSet) CanAccessBugTickets() bool { return r.Developer || r.Admin }

// CanReopenTickets reports whether the roles may reopen a closed ticket.
func (r RoleSet) CanReopenTickets() bool { return r.Developer || r.Admin }

// IsStaff reports whether the user carries any staff role.
func (r RoleSet) IsStaff() bool {
	return r.Helper || r.Moderator || r.Curator || r.Developer || r.Admin
}

// IsModerator reports whether userID holds the platform moderator or admin role.
func IsModerator(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isModeratorQuery)
}

// IsDeveloper reports whether userID holds the platform developer role.
func IsDeveloper(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isDeveloperQuery)
}

// CanAccessAdminTickets reports whether userID may work contact-admin tickets.
func CanAccessAdminTickets(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isAdminTicketStaffQuery)
}

// CanAccessBugTickets reports whether userID may work bug tickets.
func CanAccessBugTickets(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isBugTicketStaffQuery)
}

// CanReopenTickets reports whether userID may reopen closed tickets.
func CanReopenTickets(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isTicketReopenQuery)
}

// HasModerationReadAccess reports whether userID may read the moderation
// surface (helper, moderator or admin).
func HasModerationReadAccess(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isModerationReadQuery)
}

// IsStaff reports whether userID is a protected platform account: a staff
// role (helper, moderator, curator, developer or admin) or the official service account
// (users.is_service). Used to protect these accounts from moderation sanctions
// and profile rewrites, and to describe staff membership consistently.
func IsStaff(ctx context.Context, db *sql.DB, userID string) (bool, error) {
	return hasRole(ctx, db, userID, isStaffQuery)
}

// IsStaffRole reports whether role is one of the platform-staff roles. It is a
// pure predicate over the closed role vocabulary — no database access.
func IsStaffRole(role string) bool {
	switch role {
	case RoleHelper, RoleModerator, RoleCurator, RoleDeveloper, RoleAdmin:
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

// LoadRoles resolves all platform roles for a user in one query. Fails closed
// (empty RoleSet) on a nil DB, empty id or query error.
func LoadRoles(ctx context.Context, db *sql.DB, userID string) (RoleSet, error) {
	var rs RoleSet
	if db == nil || userID == "" {
		return rs, nil
	}
	rows, err := db.QueryContext(ctx,
		`SELECT role FROM user_roles WHERE user_id = $1`, userID)
	if err != nil {
		return RoleSet{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var role string
		if err := rows.Scan(&role); err != nil {
			return RoleSet{}, err
		}
		switch role {
		case RoleAdmin:
			rs.Admin = true
		case RoleDeveloper:
			rs.Developer = true
		case RoleCurator:
			rs.Curator = true
		case RoleModerator:
			rs.Moderator = true
		case RoleHelper:
			rs.Helper = true
		}
	}
	if err := rows.Err(); err != nil {
		return RoleSet{}, err
	}
	return rs, nil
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
