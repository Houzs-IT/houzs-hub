-- A reporter's edit of an open request writes a ticket_events row with kind 'edit'.
-- 000_baseline.sql fixed the kind list at six values, so the insert would be refused.
ALTER TABLE ticket_events DROP CONSTRAINT IF EXISTS ticket_events_kind_check;
ALTER TABLE ticket_events ADD CONSTRAINT ticket_events_kind_check
  CHECK (kind IN ('created', 'comment', 'status', 'assign', 'priority', 'type', 'edit'));
