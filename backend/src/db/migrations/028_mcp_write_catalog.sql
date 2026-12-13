-- AI Connector write catalog: every hub write route through propose_change / confirm_action.
-- mcp_pending_actions.kind  now the catalog action id (tickets_update, meetings_cancel...); free text, no CHECK.
-- mcp_pending_actions.tier  normal | high, so the daily limit counts high-risk confirmations on their own.
-- mcp_pending_actions.first_confirmed_at  when a high-risk proposal was confirmed in the chat and began waiting
--                     for the person's Approve in the hub (it never runs from the chat). Switches stay rows in mcp_settings (mcp.write.<module>, mcp.write.high):
--                     no row = OFF, so nothing is seeded here.
-- RE-RUN: safe, every statement is IF NOT EXISTS.
-- REVERSAL: DROP INDEX IF EXISTS mcp_pending_actions_user_tier_used_idx;
--           ALTER TABLE mcp_pending_actions DROP COLUMN IF EXISTS first_confirmed_at, DROP COLUMN IF EXISTS tier;
ALTER TABLE mcp_pending_actions ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'normal';
ALTER TABLE mcp_pending_actions ADD COLUMN IF NOT EXISTS first_confirmed_at timestamptz;
CREATE INDEX IF NOT EXISTS mcp_pending_actions_user_tier_used_idx ON mcp_pending_actions (user_id, tier, used_at);
