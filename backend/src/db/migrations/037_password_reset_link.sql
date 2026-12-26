-- "Forgot your password?": the one reset link a person can have open. Empty on every account until they ask.
--   reset_link_hash        SHA-256 of the link's random value, tied to the account as it was when the link was made
--   reset_link_expires_at  when it stops working
-- Until this file is applied the sign-in page says to ask an IT admin.
-- RE-RUN: safe, both columns are IF NOT EXISTS.
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_link_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_link_expires_at text;
-- REVERSAL: ALTER TABLE users DROP COLUMN IF EXISTS reset_link_hash, DROP COLUMN IF EXISTS reset_link_expires_at;
