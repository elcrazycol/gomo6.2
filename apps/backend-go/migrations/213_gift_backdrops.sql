-- Global upgraded-gift backdrop palettes (Telegram-style: centre, edge,
-- pattern and text colour + drop weight). Five launch backdrops.
CREATE TABLE IF NOT EXISTS gift_backdrops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL UNIQUE,
  center_color VARCHAR(9) NOT NULL,
  edge_color VARCHAR(9) NOT NULL,
  pattern_color VARCHAR(9) NOT NULL,
  text_color VARCHAR(9) NOT NULL,
  weight INTEGER NOT NULL DEFAULT 20 CHECK (weight >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE user_gifts
  ADD COLUMN IF NOT EXISTS backdrop_id UUID REFERENCES gift_backdrops(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_user_gifts_backdrop ON user_gifts(backdrop_id);

INSERT INTO gift_backdrops (name, center_color, edge_color, pattern_color, text_color, weight, sort_order)
VALUES
  ('Emerald Jade', '#0F9B78', '#04271F', '#6EE7C4', '#ECFFF9', 28, 1),
  ('Grape',        '#7A3FC4', '#1C0F2E', '#C6A3F5', '#F4EDFF', 24, 2),
  ('Crimson Ruby', '#D93453', '#3A0814', '#FF8FA0', '#FFF2F4', 22, 3),
  ('Feldgrau',     '#566E61', '#18221D', '#A7C4B3', '#EEF5F0', 16, 4),
  ('Onyx Black',   '#30323A', '#050506', '#8A8D99', '#F5F5F7', 10, 5)
ON CONFLICT (name) DO NOTHING;
