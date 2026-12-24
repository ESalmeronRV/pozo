ALTER TABLE accounts ADD COLUMN country TEXT
  CHECK (country IS NULL OR (country GLOB '[A-Z][A-Z]' AND country != 'XX'));

ALTER TABLE accounts ADD COLUMN show_country INTEGER NOT NULL DEFAULT 1
  CHECK (show_country IN (0, 1));
