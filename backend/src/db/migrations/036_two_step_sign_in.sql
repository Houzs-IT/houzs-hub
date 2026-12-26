-- Optional second step at hub sign-in: a code from an authenticator app. One row per person who has set it up; no row
-- means sign-in is the password alone, and until this file is applied everybody is treated that way.
--   secret          the authenticator key, sealed when TOTP_ENCRYPTION_KEY is set
--   enabled_at      empty while the person is still setting it up
--   last_step       the 30-second step of the last code used; a code works once
--   recovery_codes  JSON list of SHA-256 hashes of the unused one-time codes
--   challenge_hash  the sign-in that passed the password and is waiting for its code
-- Server-side only: RLS on, no policies.
-- RE-RUN: safe, the table is IF NOT EXISTS.
-- REVERSAL: DROP TABLE IF EXISTS user_two_step; (everybody is then back to password-only sign-in)
CREATE TABLE IF NOT EXISTS user_two_step (
  user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret text NOT NULL,
  enabled_at text,
  last_step bigint NOT NULL DEFAULT 0,
  recovery_codes text NOT NULL DEFAULT '[]',
  challenge_hash text,
  challenge_expires_at text
);
ALTER TABLE user_two_step ENABLE ROW LEVEL SECURITY;
