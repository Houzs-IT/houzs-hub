-- Bytes that left Supabase per organisation and day, for the cost check; see services/health/cost-watch.ts.
-- RE-RUN: safe, the statement is IF NOT EXISTS.
-- REVERSAL: DROP TABLE IF EXISTS egress_days;
CREATE TABLE IF NOT EXISTS egress_days (
  day text NOT NULL,
  organization text NOT NULL,
  uncached_bytes bigint NOT NULL,
  cached_bytes bigint NOT NULL,
  PRIMARY KEY (day, organization)
);
ALTER TABLE egress_days ENABLE ROW LEVEL SECURITY;
