-- Emoji system refinement: keep timestamps truthful on every write and add
-- indexes for the hot read paths (pack grid loading and catalog sorting).

CREATE OR REPLACE FUNCTION touch_emoji_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_emoji_packs_updated_at ON emoji_packs;
CREATE TRIGGER trg_emoji_packs_updated_at
    BEFORE UPDATE ON emoji_packs
    FOR EACH ROW EXECUTE FUNCTION touch_emoji_updated_at();

DROP TRIGGER IF EXISTS trg_custom_emojis_updated_at ON custom_emojis;
CREATE TRIGGER trg_custom_emojis_updated_at
    BEFORE UPDATE ON custom_emojis
    FOR EACH ROW EXECUTE FUNCTION touch_emoji_updated_at();

-- Packs load their emojis in sort order; the composite index covers the
-- lookup and the ORDER BY without a separate sort.
CREATE INDEX IF NOT EXISTS idx_custom_emojis_pack_order
    ON custom_emojis(pack_id, sort_order, created_at, id);

-- Catalog browse: public packs sorted by popularity/richness.
CREATE INDEX IF NOT EXISTS idx_emoji_packs_catalog
    ON emoji_packs(subscriber_count DESC, emoji_count DESC, created_at DESC)
    WHERE is_public = TRUE;
