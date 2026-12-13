-- audit_log: who did what, when, with the changed fields before and after, for every change and sign-in.
--   entity / entity_id  the record, by the number people use: ticket code, user id, role key, card id...
--   action              create, update, delete, status, assign, comment_add, confirm, sign_in, sign_in_failed, sign_out...
--   actor_*             the signed-in person, or the system whose API key called plus the real person it vouched
--                       for (actor_on_behalf_of: X-Reporter-Id and X-Person-* from the ERP).
--   before / after      only the changed fields on an update, the whole row on a create or delete.
--                       Secrets are masked by the app before the insert, never stored in clear.
-- Append-only: a trigger refuses UPDATE, DELETE and TRUNCATE. Server-side only: RLS on, no policies.
-- REVERSAL: DROP TABLE IF EXISTS audit_log; DROP FUNCTION IF EXISTS audit_log_refuse_change();
CREATE TABLE IF NOT EXISTS audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  entity text NOT NULL,
  entity_id text NOT NULL,
  action text NOT NULL,
  actor_kind text NOT NULL,
  actor_user_id integer,
  actor_name text NOT NULL,
  actor_system text,
  actor_on_behalf_of jsonb,
  via text NOT NULL,
  before jsonb,
  after jsonb,
  note text,
  ip text
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON audit_log (entity, entity_id, at);
CREATE INDEX IF NOT EXISTS audit_log_actor_idx ON audit_log (actor_user_id, at);
CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log (at);
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION audit_log_refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;
DROP TRIGGER IF EXISTS audit_log_append_only ON audit_log;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_refuse_change();
DROP TRIGGER IF EXISTS audit_log_no_truncate ON audit_log;
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_log_refuse_change();
