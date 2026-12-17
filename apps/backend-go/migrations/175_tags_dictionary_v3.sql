-- 175_tags_dictionary_v3.sql
--
-- Dictionary tweak: add cursed / cats / politics, drop sport / books / travel /
-- film. Refresh the threads.tags->topic_tags read cache for every thread that
-- still carries a cached tag list so removed tags disappear from posts too.

INSERT INTO tags (slug, name, status) VALUES
    ('cursed',   'cursed',   'trusted'),
    ('cats',     'cats',     'trusted'),
    ('politics', 'politics', 'trusted')
ON CONFLICT (slug) DO NOTHING;

DELETE FROM tags WHERE slug IN ('sport', 'books', 'travel', 'film');

UPDATE threads t
SET tags = COALESCE(t.tags, '{}'::jsonb) || jsonb_build_object('topic_tags', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
        'id', tg.id, 'slug', tg.slug, 'name', tg.name, 'status', tg.status
    ) ORDER BY tt.created_at, tg.name)
    FROM thread_tags tt
    JOIN tags tg ON tg.id = tt.tag_id
    WHERE tt.thread_id = t.id
), '[]'::jsonb))
WHERE t.tags ? 'topic_tags';
