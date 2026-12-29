package database

import (
	"database/sql"
	"fmt"
	"log"
	"os"
	"strings"
)

// RLSPosture describes the database role the application connects as.
type RLSPosture struct {
	Role         string
	Superuser    bool
	BypassRLS    bool
	RowSecurity  bool // true when the role is subject to RLS policies
	CurrentUser  string
	DatabaseName string
}

// CheckRLSPosture reads pg_roles for the current connection user. A superuser
// or a role with BYPASSRLS is not constrained by Row Level Security, even when
// the tables use FORCE ROW LEVEL SECURITY — so messenger RLS is only a real
// defense-in-depth layer when the application connects as a dedicated
// non-superuser role.
func CheckRLSPosture(db *sql.DB) (RLSPosture, error) {
	var p RLSPosture
	err := db.QueryRow(`
		SELECT current_user::text,
		       current_database()::text,
		       COALESCE(r.rolsuper, false),
		       COALESCE(r.rolbypassrls, false)
		FROM pg_roles r
		WHERE r.rolname = current_user
	`).Scan(&p.Role, &p.DatabaseName, &p.Superuser, &p.BypassRLS)
	if err != nil {
		return RLSPosture{}, fmt.Errorf("read database role posture: %w", err)
	}
	p.CurrentUser = p.Role
	p.RowSecurity = !p.Superuser && !p.BypassRLS
	return p, nil
}

// logRLSPosture logs (and, in strict deployments, fails) when the application
// connects as a role that bypasses RLS.
//
// REQUIRE_NON_SUPERUSER_DB=true turns a bypassing role into a fatal startup
// error; ALLOW_SUPERUSER_DB=true is the explicit escape hatch for a temporary
// migration window. Without REQUIRE_NON_SUPERUSER_DB the posture is logged
// loudly and startup continues so an existing deployment is not bricked by
// upgrading the binary before applying the database role migration.
func logRLSPosture(db *sql.DB) {
	p, err := CheckRLSPosture(db)
	if err != nil {
		log.Printf("[RLS] WARNING: could not determine database role posture: %v", err)
		return
	}
	if p.RowSecurity {
		log.Printf("[RLS] database role %q is subject to RLS (defense-in-depth active)", p.Role)
		return
	}
	msg := fmt.Sprintf("[RLS] WARNING: database role %q bypasses RLS (superuser=%v, bypassrls=%v). "+
		"Messenger access control is enforced by explicit handler predicates; "+
		"connect as a dedicated NOSUPERUSER NOBYPASSRLS role to enable RLS defense-in-depth "+
		"(see docs/wiki/MESSENGER_SECURITY.md).", p.Role, p.Superuser, p.BypassRLS)
	strict := strings.EqualFold(strings.TrimSpace(os.Getenv("REQUIRE_NON_SUPERUSER_DB")), "true")
	allow := strings.EqualFold(strings.TrimSpace(os.Getenv("ALLOW_SUPERUSER_DB")), "true")
	if strict && !allow {
		log.Fatalf("[RLS] FATAL: %s", msg)
	}
	log.Print(msg)
}
