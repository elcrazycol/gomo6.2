-- 173_tags.sql
--
-- Topic tags replace thread sections.
--
-- A tag starts in one of four states:
--   trusted  — in the curated dictionary: clickable, counted, searchable/indexed
--   pending  — created by a user, awaiting admin review ("grey" tag). Shown
--              on the post in a neutral colour, not clickable, not indexed
--   alias    — merged into another tag (merged_into): typing it resolves to
--              the target tag
--   rejected — deleted/banned by an admin: can never be attached again
--
-- `thread_tags` is the source of truth for associations. The API also mirrors
-- the current tag list into threads.tags->'topic_tags' (JSONB read cache) so
-- existing thread/feed queries return tags without extra round trips; admin
-- actions refresh that cache for every affected thread.

CREATE TABLE IF NOT EXISTS tags (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug        VARCHAR(64)  NOT NULL UNIQUE,
    name        VARCHAR(64)  NOT NULL,
    status      VARCHAR(16)  NOT NULL DEFAULT 'pending'
                CHECK (status IN ('trusted', 'pending', 'alias', 'rejected')),
    merged_into UUID REFERENCES tags(id) ON DELETE SET NULL,
    created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tags_status ON tags(status);

CREATE TABLE IF NOT EXISTS thread_tags (
    thread_id  UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    tag_id     UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (thread_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_thread_tags_tag_id ON thread_tags(tag_id);

-- Seed trusted dictionary. Slugs are normalised (lowercase, ё → е, spaces as
-- hyphens) and match internal/tags.Normalize exactly.
INSERT INTO tags (slug, name, status) VALUES
    ('общее',        'общее',        'trusted'),
    ('мемы',         'мемы',         'trusted'),
    ('юмор',         'юмор',         'trusted'),
    ('новости',      'новости',      'trusted'),
    ('политика',     'политика',     'trusted'),
    ('общество',     'общество',     'trusted'),
    ('обсуждение',   'обсуждение',   'trusted'),
    ('вопрос',       'вопрос',       'trusted'),
    ('помощь',       'помощь',       'trusted'),
    ('совет',        'совет',        'trusted'),
    ('технологии',   'технологии',   'trusted'),
    ('код',          'код',          'trusted'),
    ('нейросети',    'нейросети',    'trusted'),
    ('игры',         'игры',         'trusted'),
    ('музыка',       'музыка',       'trusted'),
    ('кино',         'кино',         'trusted'),
    ('сериалы',      'сериалы',      'trusted'),
    ('книги',        'книги',        'trusted'),
    ('творчество',   'творчество',   'trusted'),
    ('арт',          'арт',          'trusted'),
    ('фото',         'фото',         'trusted'),
    ('дизайн',       'дизайн',       'trusted'),
    ('наука',        'наука',        'trusted'),
    ('спорт',        'спорт',        'trusted'),
    ('путешествия',  'путешествия',  'trusted'),
    ('еда',          'еда',          'trusted'),
    ('животные',     'животные',     'trusted'),
    ('здоровье',     'здоровье',     'trusted'),
    ('образование',  'образование',  'trusted'),
    ('работа',       'работа',       'trusted'),
    ('деньги',       'деньги',       'trusted'),
    ('жизнь',        'жизнь',        'trusted'),
    ('отношения',    'отношения',    'trusted'),
    ('аниме',        'аниме',        'trusted')
ON CONFLICT (slug) DO NOTHING;
