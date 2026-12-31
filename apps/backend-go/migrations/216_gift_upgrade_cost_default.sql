-- Upgradable gifts must always have a concrete upgrade price; the dev panel
-- defaults it to 20 drops when the first model makes a gift upgradable.
UPDATE gift_catalog
SET upgrade_cost = 20
WHERE is_upgradable = TRUE AND upgrade_cost IS NULL;
