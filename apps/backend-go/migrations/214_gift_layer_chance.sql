-- Upgrade models (gift layers) get a configurable drop chance in percent.
-- Existing layers are seeded with an even split within each gift/type group.
ALTER TABLE gift_layers
  ADD COLUMN IF NOT EXISTS drop_chance INTEGER NOT NULL DEFAULT 0;

UPDATE gift_layers gl
SET drop_chance = x.base + CASE WHEN x.rn <= x.rem THEN 1 ELSE 0 END
FROM (
  SELECT id,
         (100 / COUNT(*) OVER w)::int AS base,
         (100 % COUNT(*) OVER w)::int AS rem,
         ROW_NUMBER() OVER (
           PARTITION BY gift_catalog_id, layer_type
           ORDER BY sort_order, created_at, id
         ) AS rn
  FROM gift_layers
  WINDOW w AS (PARTITION BY gift_catalog_id, layer_type)
) x
WHERE gl.id = x.id;
