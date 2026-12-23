-- AI Connector limits as atomic counters: one row per key and window, e.g. "call:u7:day:2026-12-14",
-- "call:u7:min:29421345", "write:u7:day:2026-12-14", "register:ip:203.0.113.9:hour:490355".
-- Each call takes its slot with one INSERT ... ON CONFLICT DO UPDATE ... WHERE n < limit RETURNING n
-- (services/mcp/store.ts takeSlots), so two calls at once can never both pass the last slot.
-- expires_at  when the window is over; rows past it are deleted on the way (no cron needed).
-- RE-RUN: safe, every statement is IF NOT EXISTS.
-- REVERSAL: DROP TABLE IF EXISTS mcp_counters;
CREATE TABLE IF NOT EXISTS mcp_counters (
  key text PRIMARY KEY,
  n integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_counters_expires_idx ON mcp_counters (expires_at);
ALTER TABLE mcp_counters ENABLE ROW LEVEL SECURITY;
