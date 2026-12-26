-- The last registry lookup per company domain; see services/health/domain-expiry.ts.
-- expires_at keeps the last date that was read, so a registry that stops answering does not erase it.
-- REVERSAL: DROP TABLE IF EXISTS domain_expiry;
CREATE TABLE domain_expiry (
  domain TEXT PRIMARY KEY,
  expires_at TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'hidden', 'failed')),
  failed_days INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT NOT NULL
);
ALTER TABLE domain_expiry ENABLE ROW LEVEL SECURITY;
