-- The last look at each system's nightly backup runs on GitHub; see services/health/backup-age.ts.
-- last_stored_at keeps the last good run that was read, so a GitHub that stops answering does not erase it.
-- RE-RUN: safe, the statement is IF NOT EXISTS.
-- REVERSAL: DROP TABLE IF EXISTS backup_checks;
CREATE TABLE IF NOT EXISTS backup_checks (
  system_code text PRIMARY KEY,
  outcome text NOT NULL CHECK (outcome IN ('stored', 'not_set_up', 'failed', 'none', 'no_key', 'unread')),
  last_stored_at text,
  note text NOT NULL DEFAULT '',
  checked_at text NOT NULL
);
ALTER TABLE backup_checks ENABLE ROW LEVEL SECURITY;
