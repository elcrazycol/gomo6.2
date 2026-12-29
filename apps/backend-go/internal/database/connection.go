package database

import (
	"database/sql"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	_ "github.com/lib/pq"
)

// Pool bounds. database/sql defaults to unlimited open connections. Combined
// with the per-request RLS transaction in middleware/rls.go (which pins one
// connection for the whole request) an unbounded pool lets a traffic spike open
// connections until Postgres reaches max_connections (100 by default) and
// refuses every new client. These are env-tunable so they can be raised without
// a rebuild.
const (
	defaultDBMaxOpenConns = 25
	dbConnMaxLifetime     = 30 * time.Minute
	dbConnMaxIdleTime     = 5 * time.Minute
)

// OpenPool opens a bounded connection pool to an explicit PostgreSQL URL
// without running migrations. Used for the privileged system/maintenance pool
// (from MIGRATION_DATABASE_URL/SYSTEM_DATABASE_URL) while the request pool
// connects as the least-privilege NOSUPERUSER NOBYPASSRLS role.
func OpenPool(databaseURL string) (*sql.DB, error) {
	db, err := sql.Open("postgres", databaseURL)
	if err != nil {
		return nil, fmt.Errorf("failed to open database: %w", err)
	}
	db.SetMaxOpenConns(10)
	db.SetMaxIdleConns(5)
	db.SetConnMaxLifetime(dbConnMaxLifetime)
	db.SetConnMaxIdleTime(dbConnMaxIdleTime)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, fmt.Errorf("failed to ping database: %w", err)
	}
	return db, nil
}

func InitDB() (*sql.DB, error) {
	// For now, use environment variable or default
	databaseURL := getEnv("DATABASE_URL", "postgres://user:password@localhost/gomo6?sslmode=disable")

	db, err := sql.Open("postgres", databaseURL)
	if err != nil {
		return nil, fmt.Errorf("failed to open database: %w", err)
	}

	// Bound the pool. Default idle equals maxOpen so a steady load keeps warm
	// connections instead of re-dialing on every burst.
	maxOpen := getEnvInt("DB_MAX_OPEN_CONNS", defaultDBMaxOpenConns)
	maxIdle := getEnvInt("DB_MAX_IDLE_CONNS", maxOpen)
	if maxIdle > maxOpen {
		maxIdle = maxOpen
	}
	db.SetMaxOpenConns(maxOpen)
	db.SetMaxIdleConns(maxIdle)
	db.SetConnMaxLifetime(dbConnMaxLifetime)
	db.SetConnMaxIdleTime(dbConnMaxIdleTime)
	log.Printf("Database pool: maxOpen=%d maxIdle=%d connMaxLifetime=%s", maxOpen, maxIdle, dbConnMaxLifetime)

	// Test connection
	if err := db.Ping(); err != nil {
		return nil, fmt.Errorf("failed to ping database: %w", err)
	}

	// Verify RLS posture of the application role. We do this before running
	// migrations so a misconfigured production role is visible immediately in
	// the startup log (strict mode fails before serving traffic).
	logRLSPosture(db)

	// Migrations may require DDL privileges the runtime role intentionally does
	// not have (NOSUPERUSER/NOBYPASSRLS app role). When MIGRATION_DATABASE_URL is
	// set, run them through that owner connection and keep the app connection
	// least-privileged.
	if migrationURL := strings.TrimSpace(os.Getenv("MIGRATION_DATABASE_URL")); migrationURL != "" && migrationURL != databaseURL {
		migrationDB, mErr := sql.Open("postgres", migrationURL)
		if mErr != nil {
			return nil, fmt.Errorf("failed to open migration database: %w", mErr)
		}
		migrationDB.SetMaxOpenConns(2)
		defer migrationDB.Close()
		if mErr := migrationDB.Ping(); mErr != nil {
			return nil, fmt.Errorf("failed to ping migration database: %w", mErr)
		}
		if mErr := RunMigrations(migrationDB); mErr != nil {
			return nil, fmt.Errorf("migration failed: %w", mErr)
		}
	} else if err := RunMigrations(db); err != nil {
		return nil, fmt.Errorf("migration failed: %w", err)
	}

	log.Println("Database connected successfully")
	return db, nil
}
