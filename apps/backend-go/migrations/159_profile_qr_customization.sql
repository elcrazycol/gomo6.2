-- «QR-код профиля» — the owner designs the QR card (card colour + a custom
-- emoji wallpaper) and every viewer sees that design, not their own. The skin
-- used to live only in the visitor's localStorage; these two columns make it
-- part of the profile.
ALTER TABLE profile_customization
    ADD COLUMN IF NOT EXISTS qr_color VARCHAR(7) DEFAULT '#ffffff',
    ADD COLUMN IF NOT EXISTS qr_emoji_id UUID REFERENCES custom_emojis(id) ON DELETE SET NULL;

-- Storage-level format guard (defense in depth — the API also sanitizes and
-- requires a light colour, so the derived dark modules always stay scannable).
ALTER TABLE profile_customization
    ADD CONSTRAINT profile_customization_qr_color_format
    CHECK (qr_color IS NULL OR qr_color ~ '^#[0-9a-f]{6}$');
