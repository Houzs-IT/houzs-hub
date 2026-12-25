-- A handed-out password (new account or reset) stops working after a while if nobody used it.
--   users.temporary_password_expires_at  set with every handed-out password, cleared when the person chooses their own.
-- Accounts still waiting for a first password get 7 days from this migration; after that an admin resets them again.
-- RE-RUN: safe, the column is IF NOT EXISTS and only empty values are filled.
-- REVERSAL: ALTER TABLE users DROP COLUMN IF EXISTS temporary_password_expires_at;
ALTER TABLE users ADD COLUMN IF NOT EXISTS temporary_password_expires_at text;
UPDATE users SET temporary_password_expires_at = to_char((now() AT TIME ZONE 'utc') + interval '7 days', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  WHERE must_change_password = 1 AND temporary_password_expires_at IS NULL;
