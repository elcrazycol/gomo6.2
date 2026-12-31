-- Backdrop palette refresh: Crimson Ruby becomes rare, Feldgrau retired
-- (kept inactive for already-upgraded gifts), five new colours added.
UPDATE gift_backdrops
SET is_active = FALSE, weight = 0, updated_at = NOW()
WHERE name = 'Feldgrau';

UPDATE gift_backdrops SET weight = 20, sort_order = 1, updated_at = NOW() WHERE name = 'Emerald Jade';
UPDATE gift_backdrops SET weight = 14, sort_order = 3, updated_at = NOW() WHERE name = 'Grape';
UPDATE gift_backdrops SET weight = 10, sort_order = 6, updated_at = NOW() WHERE name = 'Onyx Black';
UPDATE gift_backdrops SET weight = 5,  sort_order = 8, updated_at = NOW() WHERE name = 'Crimson Ruby';

INSERT INTO gift_backdrops (name, center_color, edge_color, pattern_color, text_color, weight, sort_order, is_active)
VALUES
  ('Midnight Sapphire', '#2B55C9', '#0A1235', '#8FB4FF', '#F4F7FF', 16, 2, TRUE),
  ('Satin Gold',        '#E3A93A', '#3D2405', '#FFE39A', '#FFF8E7', 14, 4, TRUE),
  ('Aquamarine',        '#11B8B0', '#032A2E', '#7FF5EE', '#ECFFFF', 12, 5, TRUE),
  ('Rose Quartz',       '#E0457B', '#3A0A20', '#FFA8C4', '#FFF1F6', 6,  7, TRUE),
  ('Platinum',          '#EEF1F6', '#9AA4B8', '#FFFFFF', '#141822', 3,  9, TRUE)
ON CONFLICT (name) DO UPDATE SET
  center_color = EXCLUDED.center_color,
  edge_color = EXCLUDED.edge_color,
  pattern_color = EXCLUDED.pattern_color,
  text_color = EXCLUDED.text_color,
  weight = EXCLUDED.weight,
  sort_order = EXCLUDED.sort_order,
  is_active = TRUE,
  updated_at = NOW();
