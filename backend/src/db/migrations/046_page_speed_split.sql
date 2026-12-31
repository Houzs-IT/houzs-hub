-- Where the opening time of a page went: our server, the network, code download. The rest is split_ms minus the three.
-- split_opened counts the openings that told it (older builds do not), slow_* are the same sums for the openings over 3 s.
-- RE-RUN: safe, the statement is IF NOT EXISTS.
-- REVERSAL: ALTER TABLE page_speed DROP COLUMN split_opened, DROP COLUMN split_ms, DROP COLUMN server_ms, DROP COLUMN network_ms, DROP COLUMN code_ms, DROP COLUMN slow_split_opened, DROP COLUMN slow_ms, DROP COLUMN slow_server_ms, DROP COLUMN slow_network_ms, DROP COLUMN slow_code_ms;
ALTER TABLE page_speed
  ADD COLUMN IF NOT EXISTS split_opened integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS split_ms bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS server_ms bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS network_ms bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS code_ms bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS slow_split_opened integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS slow_ms bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS slow_server_ms bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS slow_network_ms bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS slow_code_ms bigint NOT NULL DEFAULT 0;
