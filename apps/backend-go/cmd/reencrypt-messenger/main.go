package main

import (
	"context"
	"database/sql"
	"flag"
	"log"
	"os"
	"strings"

	"github.com/gomo6/backend/internal/crypto"
	"github.com/gomo6/backend/internal/storage"

	_ "github.com/lib/pq"
)

// reencrypt-messenger migrates server-mode messenger rows to the active keyring
// key (v3 envelope). It is idempotent: rows already in the v3 format with the
// active key are skipped. Opaque conversations (notes / experimental E2E) are
// never touched — the server cannot decrypt them.
//
// Usage:
//
//	DATABASE_URL=... MESSENGER_ENCRYPTION_KEYS="old=...,new=..." \
//	MESSENGER_ENCRYPTION_KEY_ID=new \
//	go run ./cmd/reencrypt-messenger
//
// Optional attachments pass (uses the server's Garage env / s3.env):
//
//	go run ./cmd/reencrypt-messenger -attachments -batch 100
func main() {
	attachments := flag.Bool("attachments", false, "also re-encrypt objects in the private uploads bucket")
	batch := flag.Int("batch", 500, "rows per update batch / attachment progress step")
	flag.Parse()

	dbURL := strings.TrimSpace(os.Getenv("MIGRATION_DATABASE_URL"))
	if dbURL == "" {
		dbURL = strings.TrimSpace(os.Getenv("DATABASE_URL"))
	}
	if dbURL == "" {
		log.Fatal("DATABASE_URL (or MIGRATION_DATABASE_URL) is required")
	}
	if strings.TrimSpace(os.Getenv("MESSENGER_ENCRYPTION_KEYS")) == "" && strings.TrimSpace(os.Getenv("MESSENGER_ENCRYPTION_KEY")) == "" && strings.TrimSpace(os.Getenv("ENCRYPTION_KEY")) == "" {
		log.Fatal("messenger encryption keys are required")
	}
	active := crypto.ActiveKeyID()
	if active == "" {
		log.Fatal("no active messenger encryption key configured")
	}
	log.Printf("reencrypt-messenger: active key id=%q keys=%v", active, crypto.KeyIDs())

	db, err := sql.Open("postgres", dbURL)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer db.Close()
	if err := db.Ping(); err != nil {
		log.Fatalf("ping database: %v", err)
	}

	messages, msgSkipped, msgErrors, err := reencryptMessages(db, *batch)
	if err != nil {
		log.Fatalf("messages: %v", err)
	}
	log.Printf("chat_messages: rewritten=%d skipped=%d errors=%d", messages, msgSkipped, msgErrors)

	previews, prevSkipped, prevErrors, err := reencryptPreviews(db, *batch)
	if err != nil {
		log.Fatalf("previews: %v", err)
	}
	log.Printf("chat_conversations previews: rewritten=%d skipped=%d errors=%d", previews, prevSkipped, prevErrors)

	if *attachments {
		if err := reencryptAttachments(*batch); err != nil {
			log.Fatalf("attachments: %v", err)
		}
	}
	log.Println("reencrypt-messenger: done")
}

func reencryptMessages(db *sql.DB, batch int) (rewritten, skipped, errs int, err error) {
	lastID := ""
	for {
		rows, qerr := db.Query(`
			SELECT m.id::text, m.conversation_id::text, m.content
			FROM chat_messages m
			JOIN chat_conversations c ON c.id = m.conversation_id
			WHERE m.is_deleted = false
			  AND m.content <> ''
			  AND COALESCE(c.is_notes, false) = false
			  AND COALESCE(c.encryption_mode, 'server') = 'server'
			  AND m.content NOT LIKE 'gomo6enc3:%' || '%'
			  AND m.id::text > $1
			ORDER BY m.id::text
			LIMIT $2
		`, lastID, batch)
		if qerr != nil {
			return rewritten, skipped, errs, qerr
		}
		type row struct{ id, conv, content string }
		items := make([]row, 0, batch)
		for rows.Next() {
			var r row
			if scanErr := rows.Scan(&r.id, &r.conv, &r.content); scanErr != nil {
				rows.Close()
				return rewritten, skipped, errs, scanErr
			}
			items = append(items, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return rewritten, skipped, errs, err
		}
		if len(items) == 0 {
			return rewritten, skipped, errs, nil
		}
		for _, r := range items {
			lastID = r.id
			plain, derr := crypto.DecryptMessageContent(r.conv, r.id, r.content)
			if derr != nil {
				log.Printf("message %s: skip (decrypt failed: %v)", r.id, derr)
				errs++
				continue
			}
			enc, eerr := crypto.EncryptMessageContent(r.conv, r.id, plain)
			if eerr != nil {
				errs++
				log.Printf("message %s: encrypt failed: %v", r.id, eerr)
				continue
			}
			res, uerr := db.Exec(`UPDATE chat_messages SET content = $2 WHERE id = $1::uuid AND content = $3`, r.id, enc, r.content)
			if uerr != nil {
				errs++
				log.Printf("message %s: update failed: %v", r.id, uerr)
				continue
			}
			if n, _ := res.RowsAffected(); n > 0 {
				rewritten++
			} else {
				skipped++
			}
		}
	}
}

func reencryptPreviews(db *sql.DB, batch int) (rewritten, skipped, errs int, err error) {
	lastID := ""
	for {
		rows, qerr := db.Query(`
			SELECT c.id::text, c.last_message_preview
			FROM chat_conversations c
			WHERE c.last_message_preview IS NOT NULL
			  AND c.last_message_preview <> ''
			  AND COALESCE(c.is_notes, false) = false
			  AND COALESCE(c.encryption_mode, 'server') = 'server'
			  AND c.last_message_preview NOT LIKE 'gomo6enc3:%' || '%'
			  AND c.id::text > $1
			ORDER BY c.id::text
			LIMIT $2
		`, lastID, batch)
		if qerr != nil {
			return rewritten, skipped, errs, qerr
		}
		type row struct{ id, preview string }
		items := make([]row, 0, batch)
		for rows.Next() {
			var r row
			if scanErr := rows.Scan(&r.id, &r.preview); scanErr != nil {
				rows.Close()
				return rewritten, skipped, errs, scanErr
			}
			items = append(items, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return rewritten, skipped, errs, err
		}
		if len(items) == 0 {
			return rewritten, skipped, errs, nil
		}
		for _, r := range items {
			lastID = r.id
			plain, derr := crypto.DecryptPreview(r.id, r.preview)
			if derr != nil {
				log.Printf("preview %s: skip (decrypt failed: %v)", r.id, derr)
				errs++
				continue
			}
			enc, eerr := crypto.EncryptPreview(r.id, plain)
			if eerr != nil {
				errs++
				log.Printf("preview %s: encrypt failed: %v", r.id, eerr)
				continue
			}
			res, uerr := db.Exec(`UPDATE chat_conversations SET last_message_preview = $2 WHERE id = $1::uuid AND last_message_preview = $3`, r.id, enc, r.preview)
			if uerr != nil {
				errs++
				log.Printf("preview %s: update failed: %v", r.id, uerr)
				continue
			}
			if n, _ := res.RowsAffected(); n > 0 {
				rewritten++
			} else {
				skipped++
			}
		}
	}
}

func reencryptAttachments(progress int) error {
	client, err := storage.NewStorageClient()
	if err != nil {
		return err
	}
	total, changed, failed := 0, 0, 0
	for {
		// ForEachObject streams all objects in the private uploads bucket.
		err := client.ForEachObject(context.Background(), "uploads", "", func(obj storage.ListedObject) error {
			total++
			did, rerr := client.ReencryptObject("uploads", obj.Key)
			if rerr != nil {
				failed++
				log.Printf("attachment %s: %v", obj.Key, rerr)
			} else if did {
				changed++
			}
			if progress > 0 && total%progress == 0 {
				log.Printf("attachments: scanned=%d reencrypted=%d failed=%d", total, changed, failed)
			}
			return nil
		})
		if err != nil {
			return err
		}
		break
	}
	log.Printf("attachments: scanned=%d reencrypted=%d failed=%d", total, changed, failed)
	if failed > 0 {
		return &attachmentErrors{failed: failed}
	}
	return nil
}

type attachmentErrors struct{ failed int }

func (e *attachmentErrors) Error() string {
	return "some attachments failed to re-encrypt (see log)"
}
