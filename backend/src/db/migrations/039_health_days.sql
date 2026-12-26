-- One row per checked address per Malaysia day. health_checks and health_reports keep 7 days only,
-- so this summary is what remains of a day; see services/health/rollup.ts.
-- criticals and warnings belong to the system, so its addresses carry the same numbers.
-- REVERSAL: DROP TABLE IF EXISTS health_days;
CREATE TABLE health_days (
  day TEXT NOT NULL,
  target_id INTEGER NOT NULL REFERENCES health_targets(id) ON DELETE CASCADE,
  checks INTEGER NOT NULL,
  ok_count INTEGER NOT NULL,
  avg_ms INTEGER,
  max_ms INTEGER,
  down_minutes INTEGER NOT NULL,
  criticals INTEGER NOT NULL DEFAULT 0,
  warnings INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, target_id)
);
ALTER TABLE health_days ENABLE ROW LEVEL SECURITY;
