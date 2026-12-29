package main

import (
	"context"
	"database/sql"
	"flag"
	"log"
	"os"
	"strings"
	"time"

	"github.com/gomo6/backend/internal/storage"

	_ "github.com/lib/pq"
)

// messenger-retention purges data that no longer serves a purpose:
//
//   - message tombstones (is_deleted=true rows kept only for delta sync) older
//     than -tombstone-days (default 30);
//   - orphaned objects in the private uploads bucket under */messenger/ that
//     are not referenced by any message_attachments row (url or preview_key)
//     and are older than -orphan-days (default 7).
//
// Dry-run by default: prints what would be removed. Pass -apply to delete.
// Run daily from cron/systemd timer on the VPS (see docs/wiki/MESSENGER_HARDENING_ROLLOUT.md).
func main() {
	apply := flag.Bool("apply", false, "actually delete (default: dry run)")
	tombstoneDays := flag.Int("tombstone-days", envInt("MESSENGER_TOMBSTONE_RETENTION_DAYS", 30), "delete tombstones older than N days")
	orphanDays := flag.Int("orphan-days", envInt("MESSENGER_ORPHAN_UPLOAD_DAYS", 7), "delete orphan uploads older than N days")
	skipAttachments := flag.Bool("skip-attachments", false, "do not scan the uploads bucket")
	flag.Parse()

	if *tombstoneDays < 1 || *orphanDays < 1 {
		log.Fatal("retention windows must be >= 1 day")
	}
	dbURL := strings.TrimSpace(os.Getenv("MIGRATION_DATABASE_URL"))
	if dbURL == "" {
		dbURL = strings.TrimSpace(os.Getenv("DATABASE_URL"))
	}
	if dbURL == "" {
		log.Fatal("DATABASE_URL (or MIGRATION_DATABASE_URL) is required")
	}
	db, err := sql.Open("postgres", dbURL)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer db.Close()
	if err := db.Ping(); err != nil {
		log.Fatalf("ping database: %v", err)
	}

	purgeTombstones(db, *tombstoneDays, *apply)
	if !*skipAttachments {
		purgeOrphanUploads(db, *orphanDays, *apply)
	}
	if !*apply {
		log.Println("dry run only — pass -apply to delete")
	}
}

func envInt(key string, def int) int {
	if raw := strings.TrimSpace(os.Getenv(key)); raw != "" {
		if n, err := time.ParseDuration(raw + "s"); err == nil && n > 0 {
			return int(n.Seconds())
		}
	}
	return def
}

func purgeTombstones(db *sql.DB, days int, apply bool) {
	cutoff := time.Now().UTC().Add(-time.Duration(days) * 24 * time.Hour)
	if !apply {
		var count int
		if err := db.QueryRow(`
			SELECT COUNT(*) FROM chat_messages
			WHERE is_deleted = true AND COALESCE(deleted_at, sent_at) < $1
		`, cutoff).Scan(&count); err != nil {
			log.Printf("tombstones: count failed: %v", err)
			return
		}
		log.Printf("tombstones: would purge %d row(s) older than %s", count, cutoff.Format(time.RFC3339))
		return
	}
	res, err := db.Exec(`
		DELETE FROM chat_messages
		WHERE is_deleted = true AND COALESCE(deleted_at, sent_at) < $1
	`, cutoff)
	if err != nil {
		log.Printf("tombstones: delete failed: %v", err)
		return
	}
	if n, _ := res.RowsAffected(); n > 0 {
		log.Printf("tombstones: purged %d row(s)", n)
	} else {
		log.Println("tombstones: nothing to purge")
	}
}

func purgeOrphanUploads(db *sql.DB, days int, apply bool) {
	client, err := storage.NewStorageClient()
	if err != nil {
		log.Printf("orphan uploads: storage unavailable: %v", err)
		return
	}
	cutoff := time.Now().UTC().Add(-time.Duration(days) * 24 * time.Hour)
	scanned, orphaned, deleted, referenced := 0, 0, 0, 0
	err = client.ForEachObject(context.Background(), "uploads", "", func(obj storage.ListedObject) error {
		scanned++
		if !strings.Contains(obj.Key, "/messenger/") {
			return nil
		}
		if obj.LastModified.After(cutoff) {
			return nil
		}
		var exists bool
		if err := db.QueryRow(`
			SELECT EXISTS(
				SELECT 1 FROM message_attachments
				WHERE url = $1 OR COALESCE(meta->>'preview_key', '') = $1
			)
		`, obj.Key).Scan(&exists); err != nil {
			log.Printf("orphan uploads: lookup %s failed: %v", obj.Key, err)
			return nil
		}
		if exists {
			referenced++
			return nil
		}
		orphaned++
		if !apply {
			if orphaned <= 20 {
				log.Printf("orphan uploads: would delete %s", obj.Key)
			}
			return nil
		}
		if err := client.DeleteFile("uploads", obj.Key); err != nil {
			log.Printf("orphan uploads: delete %s failed: %v", obj.Key, err)
			return nil
		}
		deleted++
		return nil
	})
	if err != nil {
		log.Printf("orphan uploads: scan failed: %v", err)
	}
	log.Printf("orphan uploads: scanned=%d referenced=%d orphaned=%d deleted=%d", scanned, referenced, orphaned, deleted)
}
