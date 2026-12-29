-- When in the day pages were slow, what they were waiting for, and how many requests failed. Sent together with the
-- page timings of page_speed, which stays as it is. slot = half hours after midnight, Malaysia time (0 to 47).
-- 30 days are kept. system_code has no foreign key: a report must never fail because of the list of systems.
-- RE-RUN: safe, the statements are IF NOT EXISTS or idempotent.
-- REVERSAL: DROP TABLE IF EXISTS page_speed_slots, page_speed_requests, page_speed_totals;
CREATE TABLE IF NOT EXISTS page_speed_slots (
  day text NOT NULL,
  slot integer NOT NULL,
  system_code text NOT NULL,
  page text NOT NULL,
  device text NOT NULL,
  person_key text NOT NULL,
  opened integer NOT NULL,
  worst_ms integer NOT NULL,
  slow integer NOT NULL,
  stuck integer NOT NULL,
  PRIMARY KEY (day, slot, system_code, page, device, person_key)
);
-- Only requests that took 3 seconds or more, or that the server failed.
CREATE TABLE IF NOT EXISTS page_speed_requests (
  day text NOT NULL,
  slot integer NOT NULL,
  system_code text NOT NULL,
  page text NOT NULL,
  device text NOT NULL,
  path text NOT NULL,
  slow integer NOT NULL,
  failed integer NOT NULL,
  worst_ms integer NOT NULL,
  PRIMARY KEY (day, slot, system_code, page, device, path)
);
-- Every request, counted only.
CREATE TABLE IF NOT EXISTS page_speed_totals (
  day text NOT NULL,
  slot integer NOT NULL,
  system_code text NOT NULL,
  asked integer NOT NULL,
  over_1500 integer NOT NULL,
  over_2000 integer NOT NULL,
  failed integer NOT NULL,
  PRIMARY KEY (day, slot, system_code)
);
ALTER TABLE page_speed_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_speed_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_speed_totals ENABLE ROW LEVEL SECURITY;
