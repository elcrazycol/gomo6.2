-- 174_tags_dictionary_v2.sql
--
-- Replace the launch tag dictionary with a tighter, modern set. The first
-- launch list (Russian nouns like «аниме / арт / вопрос / деньги / дизайн /
-- еда / животные / жизнь») is scrapped entirely; tags are now short English
-- keys (meme, art, news, ...) matching how people actually tag posts.

DELETE FROM thread_tags;
DELETE FROM tags;

INSERT INTO tags (slug, name, status) VALUES
    ('meme',       'meme',       'trusted'),
    ('art',        'art',        'trusted'),
    ('news',       'news',       'trusted'),
    ('tech',       'tech',       'trusted'),
    ('games',      'games',      'trusted'),
    ('music',      'music',      'trusted'),
    ('film',       'film',       'trusted'),
    ('anime',      'anime',      'trusted'),
    ('sport',      'sport',      'trusted'),
    ('photo',      'photo',      'trusted'),
    ('design',     'design',     'trusted'),
    ('code',       'code',       'trusted'),
    ('ai',         'ai',         'trusted'),
    ('food',       'food',       'trusted'),
    ('travel',     'travel',     'trusted'),
    ('books',      'books',      'trusted'),
    ('life',       'life',       'trusted'),
    ('question',   'question',   'trusted'),
    ('discussion', 'discussion', 'trusted'),
    ('nsfw',       'nsfw',       'trusted')
ON CONFLICT (slug) DO NOTHING;
