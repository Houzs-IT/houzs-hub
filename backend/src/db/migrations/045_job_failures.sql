-- A row per background job of the hub whose last run failed; the job's next good run removes it.
-- RE-RUN: safe, the statement is IF NOT EXISTS.
-- REVERSAL: DROP TABLE IF EXISTS job_failures;
CREATE TABLE IF NOT EXISTS job_failures (
  job text PRIMARY KEY,
  since text NOT NULL,
  runs integer NOT NULL,
  error text NOT NULL
);
ALTER TABLE job_failures ENABLE ROW LEVEL SECURITY;
