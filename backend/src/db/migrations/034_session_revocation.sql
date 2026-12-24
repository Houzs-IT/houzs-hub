-- Hub sign-in sessions can be ended before they expire.
--   users.session_version  goes up on a password change or an admin reset; a session cookie signed with an older
--                          version stops working. Existing users start at 0, the version an older cookie is read
--                          as, so nobody is signed out by this migration.
--   revoked_sessions       one row per signed-out session (the cookie's jti) until the cookie would have expired.
-- Server-side only: RLS on, no policies.
-- RE-RUN: safe, every statement is IF NOT EXISTS.
-- REVERSAL: DROP TABLE IF EXISTS revoked_sessions; ALTER TABLE users DROP COLUMN IF EXISTS session_version;
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS revoked_sessions_expires_idx ON revoked_sessions (expires_at);
ALTER TABLE revoked_sessions ENABLE ROW LEVEL SECURITY;
