-- Structured reports from other systems' AI connectors (e.g. "the AI said 12, my screen says 14"), and the
-- tables the later loop collector and weekly report write to.
-- tickets.meta             small JSON object the calling system attaches (question, call id, metric...); 8 KB at most.
-- tickets.source_kind      what raised it, e.g. mcp_error; null for tickets people raise by hand.
-- tickets.idempotency_key  the caller's own key: a retry with the same key returns the first ticket.
-- loop_items               one row per distinct unanswered question, tool error or wrong-answer report per system.
-- mcp_loop_runs            one row per collector, exam or weekly report run, with its outcome.
-- Additive only: new nullable columns without defaults, so no existing row is rewritten.
-- RE-RUN: safe, every statement is IF NOT EXISTS or checks first.
-- REVERSAL: DROP TABLE IF EXISTS mcp_loop_runs; DROP TABLE IF EXISTS loop_items;
--           ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_meta_size_check;
--           DROP INDEX IF EXISTS tickets_source_kind_idx; DROP INDEX IF EXISTS tickets_idempotency_key_idx;
--           ALTER TABLE tickets DROP COLUMN IF EXISTS idempotency_key, DROP COLUMN IF EXISTS source_kind, DROP COLUMN IF EXISTS meta;
-- The deploy runs this in one transaction: give up rather than queue every ticket call behind a long lock.
SET LOCAL lock_timeout = '5s';
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS meta jsonb;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS source_kind text;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS idempotency_key text;

-- Null keys never clash, so tickets without a key are unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS tickets_idempotency_key_idx ON tickets (system_code, idempotency_key);
CREATE INDEX IF NOT EXISTS tickets_source_kind_idx ON tickets (system_code, source_kind, created_at) WHERE source_kind IS NOT NULL;

-- The app refuses meta over 8 KB as compact JSON; the column allows twice that for the spaces Postgres adds when it prints jsonb.
-- NOT VALID: checks new and changed rows only, so adding it does not scan the table.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tickets_meta_size_check') THEN
    ALTER TABLE tickets ADD CONSTRAINT tickets_meta_size_check
      CHECK (meta IS NULL OR (jsonb_typeof(meta) = 'object' AND octet_length(meta::text) <= 16384)) NOT VALID;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS loop_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  system_code text NOT NULL,
  item_key text NOT NULL,
  kind text NOT NULL,
  tool text,
  metric_id text,
  text_redacted text,
  count integer NOT NULL DEFAULT 1,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  ticket_code text,
  status text NOT NULL DEFAULT 'new',
  CONSTRAINT loop_items_text_length_check CHECK (text_redacted IS NULL OR char_length(text_redacted) <= 300)
);
CREATE UNIQUE INDEX IF NOT EXISTS loop_items_system_key_idx ON loop_items (system_code, item_key);
CREATE INDEX IF NOT EXISTS loop_items_last_seen_idx ON loop_items (system_code, kind, last_seen);
ALTER TABLE loop_items ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS mcp_loop_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'running',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  systems jsonb,
  summary jsonb,
  error text
);
CREATE INDEX IF NOT EXISTS mcp_loop_runs_kind_idx ON mcp_loop_runs (kind, started_at);
ALTER TABLE mcp_loop_runs ENABLE ROW LEVEL SECURITY;
