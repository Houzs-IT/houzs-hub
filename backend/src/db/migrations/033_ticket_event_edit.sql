-- A reporter's edit of an open request writes a ticket_events row with kind 'edit'.
-- 014_ticket_module.sql fixed the kind list at seven values, so the insert would be refused.
ALTER TABLE ticket_events DROP CONSTRAINT IF EXISTS ticket_events_kind_check;
ALTER TABLE ticket_events ADD CONSTRAINT ticket_events_kind_check
  CHECK (kind IN ('created', 'comment', 'status', 'assign', 'priority', 'type', 'module', 'edit'));
