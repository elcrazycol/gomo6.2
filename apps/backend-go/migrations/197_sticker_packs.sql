-- Sticker packs (separate from emoji packs): stickers are sent as standalone
-- messages in the messenger, never inserted inline into text.

CREATE TABLE IF NOT EXISTS sticker_packs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(100) NOT NULL,
    slug VARCHAR(100) NOT NULL UNIQUE,
    description TEXT,
    icon_url TEXT,
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sticker_count INTEGER NOT NULL DEFAULT 0,
    subscriber_count INTEGER NOT NULL DEFAULT 0,
    is_public BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sticker_packs_author ON sticker_packs(author_id);
CREATE INDEX IF NOT EXISTS idx_sticker_packs_slug ON sticker_packs(slug);
CREATE INDEX IF NOT EXISTS idx_sticker_packs_public ON sticker_packs(is_public) WHERE is_public = TRUE;

CREATE TABLE IF NOT EXISTS stickers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pack_id UUID NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
    name VARCHAR(200) NOT NULL,
    image_url TEXT NOT NULL,
    is_animated BOOLEAN NOT NULL DEFAULT FALSE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stickers_pack_order ON stickers(pack_id, sort_order, created_at, id);

CREATE TABLE IF NOT EXISTS user_sticker_subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pack_id UUID NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(user_id, pack_id)
);

CREATE INDEX IF NOT EXISTS idx_sticker_subs_user ON user_sticker_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_sticker_subs_pack ON user_sticker_subscriptions(pack_id);

CREATE OR REPLACE FUNCTION update_sticker_pack_count()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE sticker_packs SET sticker_count = sticker_count + 1 WHERE id = NEW.pack_id;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        UPDATE sticker_packs SET sticker_count = GREATEST(0, sticker_count - 1) WHERE id = OLD.pack_id;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_stickers_count ON stickers;
CREATE TRIGGER trg_stickers_count
    AFTER INSERT OR DELETE ON stickers
    FOR EACH ROW EXECUTE FUNCTION update_sticker_pack_count();

CREATE OR REPLACE FUNCTION update_sticker_pack_subscriber_count()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE sticker_packs SET subscriber_count = subscriber_count + 1 WHERE id = NEW.pack_id;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        UPDATE sticker_packs SET subscriber_count = GREATEST(0, subscriber_count - 1) WHERE id = OLD.pack_id;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sticker_subs_count ON user_sticker_subscriptions;
CREATE TRIGGER trg_sticker_subs_count
    AFTER INSERT OR DELETE ON user_sticker_subscriptions
    FOR EACH ROW EXECUTE FUNCTION update_sticker_pack_subscriber_count();

CREATE OR REPLACE FUNCTION touch_sticker_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sticker_packs_updated_at ON sticker_packs;
CREATE TRIGGER trg_sticker_packs_updated_at
    BEFORE UPDATE ON sticker_packs
    FOR EACH ROW EXECUTE FUNCTION touch_sticker_updated_at();

DROP TRIGGER IF EXISTS trg_stickers_updated_at ON stickers;
CREATE TRIGGER trg_stickers_updated_at
    BEFORE UPDATE ON stickers
    FOR EACH ROW EXECUTE FUNCTION touch_sticker_updated_at();
