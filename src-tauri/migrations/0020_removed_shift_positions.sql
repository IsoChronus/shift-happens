-- A removed extra can have the same short code as another position. The
-- assignment owns its immutable position until deletion. At that point the
-- editor preserves it in each baseline that still refers to the extra.
-- An extra removed before this migration has only its original label.
ALTER TABLE published_slots ADD COLUMN removed_position_id TEXT;
ALTER TABLE published_slots ADD COLUMN removed_position_name TEXT;
ALTER TABLE reopened_roster ADD COLUMN removed_position_id TEXT;
ALTER TABLE reopened_roster ADD COLUMN removed_position_name TEXT;
