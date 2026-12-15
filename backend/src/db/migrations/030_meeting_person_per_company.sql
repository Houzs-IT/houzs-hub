-- Meeting identity per company. A person used to be their lower-case email across every system, and anyone
-- who could set their own email took over that person's meetings in every company. A person is now
-- "<system code>:<user id>" (services/meetings personKey).
--
-- Every old email key is rewritten to the person row(s) it stood for in meeting_people:
--   1. the row in the meeting's own system (meetings.created_in), unless that system is IT;
--   2. else every row from a system other than IT (each ERP vouches for its own staff's email);
--   3. else the IT row(s).
-- An IT hub account set its own email, so it never takes a meeting over from an ERP person with the same email.
-- Attendees and notifications go to every chosen row; one-person columns (organizer, booked_by, who,
-- uploaded_by, host_keys, created_by, updated_by) take the first. Keys with no person row stay as they are.
-- RE-RUN: safe, a rewritten key is no longer an old email key.
-- REVERSAL: none in SQL; restore from the backup taken before the deploy.

CREATE TEMP TABLE person_key_map ON COMMIT DROP AS
  SELECT person_key AS old_key, system_code, system_code || ':' || external_id AS new_key
  FROM meeting_people
  WHERE person_key <> system_code || ':' || external_id;

CREATE OR REPLACE FUNCTION pg_temp.scoped_person_keys(old_key TEXT, home_system TEXT) RETURNS TEXT[] LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1) THEN ARRAY[$1]
    WHEN $2 IS NOT NULL AND $2 <> 'IT' AND EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1 AND m.system_code = $2)
      THEN ARRAY(SELECT m.new_key FROM person_key_map m WHERE m.old_key = $1 AND m.system_code = $2 ORDER BY m.new_key)
    WHEN EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1 AND m.system_code <> 'IT')
      THEN ARRAY(SELECT m.new_key FROM person_key_map m WHERE m.old_key = $1 AND m.system_code <> 'IT' ORDER BY m.new_key)
    ELSE ARRAY(SELECT m.new_key FROM person_key_map m WHERE m.old_key = $1 ORDER BY m.new_key)
  END
$$;

CREATE OR REPLACE FUNCTION pg_temp.scoped_person_key(old_key TEXT, home_system TEXT) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT (pg_temp.scoped_person_keys($1, $2))[1]
$$;

UPDATE meetings SET
  organizer = pg_temp.scoped_person_key(organizer, created_in),
  booked_by = pg_temp.scoped_person_key(booked_by, created_in)
WHERE organizer IN (SELECT old_key FROM person_key_map) OR booked_by IN (SELECT old_key FROM person_key_map);

CREATE TEMP TABLE rewritten_attendees ON COMMIT DROP AS
  SELECT DISTINCT a.meeting_id, unnest(pg_temp.scoped_person_keys(a.person_key, m.created_in)) AS person_key
  FROM meeting_attendees a JOIN meetings m ON m.id = a.meeting_id
  WHERE a.person_key IN (SELECT old_key FROM person_key_map);
DELETE FROM meeting_attendees WHERE person_key IN (SELECT old_key FROM person_key_map);
INSERT INTO meeting_attendees (meeting_id, person_key) SELECT meeting_id, person_key FROM rewritten_attendees ON CONFLICT DO NOTHING;

INSERT INTO meeting_notifications (person_key, meeting_id, text, created_at, read_at)
  SELECT extra.person_key, n.meeting_id, n.text, n.created_at, n.read_at
  FROM meeting_notifications n
  LEFT JOIN meetings m ON m.id = n.meeting_id
  CROSS JOIN LATERAL unnest((pg_temp.scoped_person_keys(n.person_key, m.created_in))[2:]) AS extra(person_key)
  WHERE n.person_key IN (SELECT old_key FROM person_key_map);
UPDATE meeting_notifications n SET person_key = pg_temp.scoped_person_key(n.person_key, (SELECT m.created_in FROM meetings m WHERE m.id = n.meeting_id))
WHERE n.person_key IN (SELECT old_key FROM person_key_map);

UPDATE meeting_history h SET who = pg_temp.scoped_person_key(h.who, (SELECT m.created_in FROM meetings m WHERE m.id = h.meeting_id))
WHERE h.who IN (SELECT old_key FROM person_key_map);
UPDATE meeting_files f SET uploaded_by = pg_temp.scoped_person_key(f.uploaded_by, (SELECT m.created_in FROM meetings m WHERE m.id = f.meeting_id))
WHERE f.uploaded_by IN (SELECT old_key FROM person_key_map);
UPDATE meeting_admin_log SET who = pg_temp.scoped_person_key(who, NULL) WHERE who IN (SELECT old_key FROM person_key_map);
UPDATE meeting_rooms SET updated_by = pg_temp.scoped_person_key(updated_by, NULL) WHERE updated_by IN (SELECT old_key FROM person_key_map);

UPDATE meeting_links l SET
  created_by = pg_temp.scoped_person_key(l.created_by, l.created_in),
  host_keys = ARRAY(
    SELECT pg_temp.scoped_person_key(host.key, l.created_in)
    FROM unnest(l.host_keys) WITH ORDINALITY AS host(key, position)
    ORDER BY host.position
  )
WHERE l.created_by IN (SELECT old_key FROM person_key_map) OR l.host_keys && ARRAY(SELECT old_key FROM person_key_map);

UPDATE meeting_people SET person_key = system_code || ':' || external_id WHERE person_key <> system_code || ':' || external_id;
