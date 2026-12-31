-- Models with a manually edited drop chance are pinned: later edits only
-- redistribute the remaining percent among the still-automatic models.
ALTER TABLE gift_layers
  ADD COLUMN IF NOT EXISTS chance_locked BOOLEAN NOT NULL DEFAULT FALSE;
