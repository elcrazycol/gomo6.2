-- Client-encrypted notes key backup (passphrase-wrapped DEK).
--
-- The client encrypts the personal notes data key with a key derived from the
-- user's passphrase (and a separate recovery code) and uploads only the opaque
-- wrapped blob. The server never sees the passphrase or the data key, so it
-- cannot decrypt notes; it merely lets a new device fetch the wrapped key.

CREATE TABLE IF NOT EXISTS messenger_notes_keys (
    user_id    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    payload    TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- RLS: every user can only read/write their own wrapped key backup.
ALTER TABLE messenger_notes_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE messenger_notes_keys FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'notes_keys_select') THEN
        CREATE POLICY notes_keys_select ON messenger_notes_keys FOR SELECT USING (
            user_id = current_setting('app.current_user_id', true)::UUID
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'notes_keys_insert') THEN
        CREATE POLICY notes_keys_insert ON messenger_notes_keys FOR INSERT WITH CHECK (
            user_id = current_setting('app.current_user_id', true)::UUID
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'notes_keys_update') THEN
        CREATE POLICY notes_keys_update ON messenger_notes_keys FOR UPDATE USING (
            user_id = current_setting('app.current_user_id', true)::UUID
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'notes_keys_delete') THEN
        CREATE POLICY notes_keys_delete ON messenger_notes_keys FOR DELETE USING (
            user_id = current_setting('app.current_user_id', true)::UUID
        );
    END IF;
END $$;
