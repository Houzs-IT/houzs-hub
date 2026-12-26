-- How long each page took to show its figures, sent by the hub's own pages and by the other systems.
-- One row per day (Malaysia date), system, page pattern, device and person; each send adds to it. 30 days are kept.
-- system_code has no foreign key: a report must never fail because of the list of systems.
-- RE-RUN: safe, the statements are IF NOT EXISTS or idempotent.
-- REVERSAL: DROP TABLE IF EXISTS page_speed;
CREATE TABLE IF NOT EXISTS page_speed (
  day text NOT NULL,
  system_code text NOT NULL,
  page text NOT NULL,
  device text NOT NULL,
  person_key text NOT NULL,
  person_name text NOT NULL,
  opened integer NOT NULL,
  total_ms bigint NOT NULL,
  worst_ms integer NOT NULL,
  slow integer NOT NULL,
  stuck integer NOT NULL,
  PRIMARY KEY (day, system_code, page, device, person_key)
);
ALTER TABLE page_speed ENABLE ROW LEVEL SECURITY;
