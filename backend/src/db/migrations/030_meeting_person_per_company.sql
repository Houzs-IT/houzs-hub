-- Meeting identity per company. A person used to be their lower-case email across every system, and anyone
-- who could set their own email took over that person's meetings in every company. A person is now
-- "<system code>:<user id>" (services/meetings personKey).
--
-- Every email key still stored is rewritten to the person row(s) with that email in meeting_people:
--   1. booked_by of a meeting made in the hub (created_in IT): the IT row, since only a hub user can have
--      booked it; its organizer too, but only when the organizer is the booker (a hub user can book for
--      someone else, and an IT account that set that person's email must not get their meeting);
--   2. the row in the meeting's own system, unless that system is IT;
--   3. else one row from each system other than IT (each ERP vouches for its own staff's email);
--   4. else the IT row.
-- So outside rule 1 an IT hub account never takes a meeting over from an ERP person with the same email.
-- Two rows with the same email in one system: the newest synced_at wins, then the lowest numeric user id.
-- Across systems the same order picks the first. Attendees and notifications go to every chosen row;
-- one-person columns (organizer, booked_by, who, uploaded_by, host_keys, created_by, updated_by) take the first.
-- Keys with no person row stay as they are.
-- RE-RUN: safe. scripts/post-deploy.mjs runs it again right after the Worker deploy that applied it (only
-- within an hour of applying), so email keys the old Worker wrote in that window are re-mapped too.
-- REVERSAL: none in SQL; restore from the backup taken before the deploy.

CREATE TEMP TABLE person_key_map ON COMMIT DROP AS
  SELECT old_key, system_code, new_key, pick_order
  FROM (
    SELECT
      emails.old_key,
      emails.system_code,
      emails.system_code || ':' || emails.external_id AS new_key,
      row_number() OVER (PARTITION BY emails.old_key, emails.system_code ORDER BY emails.synced_at DESC, emails.numeric_id ASC NULLS LAST, emails.external_id) AS rank_in_system,
      row_number() OVER (PARTITION BY emails.old_key ORDER BY emails.synced_at DESC, emails.numeric_id ASC NULLS LAST, emails.external_id, emails.system_code) AS pick_order
    FROM (
      SELECT
        CASE WHEN person_key <> system_code || ':' || external_id THEN person_key ELSE lower(trim(email)) END AS old_key,
        system_code, external_id, synced_at,
        CASE WHEN external_id ~ '^[0-9]{1,18}$' THEN external_id::bigint END AS numeric_id
      FROM meeting_people
    ) emails
    WHERE emails.old_key LIKE '%@%'
  ) ranked
  WHERE rank_in_system = 1;

CREATE OR REPLACE FUNCTION pg_temp.scoped_person_keys(old_key TEXT, home_system TEXT, prefer_hub BOOLEAN) RETURNS TEXT[] LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1) THEN ARRAY[$1]
    WHEN $3 AND $2 = 'IT' AND EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1 AND m.system_code = 'IT')
      THEN ARRAY(SELECT m.new_key FROM person_key_map m WHERE m.old_key = $1 AND m.system_code = 'IT')
    WHEN $2 IS NOT NULL AND $2 <> 'IT' AND EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1 AND m.system_code = $2)
      THEN ARRAY(SELECT m.new_key FROM person_key_map m WHERE m.old_key = $1 AND m.system_code = $2)
    WHEN EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1 AND m.system_code <> 'IT')
      THEN ARRAY(SELECT m.new_key FROM person_key_map m WHERE m.old_key = $1 AND m.system_code <> 'IT' ORDER BY m.pick_order)
    ELSE ARRAY(SELECT m.new_key FROM person_key_map m WHERE m.old_key = $1 ORDER BY m.pick_order)
  END
$$;

CREATE OR REPLACE FUNCTION pg_temp.scoped_person_key(old_key TEXT, home_system TEXT, prefer_hub BOOLEAN DEFAULT false) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT (pg_temp.scoped_person_keys($1, $2, $3))[1]
$$;

UPDATE meetings SET
  organizer = pg_temp.scoped_person_key(organizer, created_in, organizer = booked_by),
  booked_by = pg_temp.scoped_person_key(booked_by, created_in, true)
WHERE organizer IN (SELECT old_key FROM person_key_map) OR booked_by IN (SELECT old_key FROM person_key_map);

CREATE TEMP TABLE rewritten_attendees ON COMMIT DROP AS
  SELECT DISTINCT a.meeting_id, unnest(pg_temp.scoped_person_keys(a.person_key, m.created_in, false)) AS person_key
  FROM meeting_attendees a JOIN meetings m ON m.id = a.meeting_id
  WHERE a.person_key IN (SELECT old_key FROM person_key_map);
DELETE FROM meeting_attendees WHERE person_key IN (SELECT old_key FROM person_key_map);
INSERT INTO meeting_attendees (meeting_id, person_key) SELECT meeting_id, person_key FROM rewritten_attendees ON CONFLICT DO NOTHING;

INSERT INTO meeting_notifications (person_key, meeting_id, text, created_at, read_at)
  SELECT extra.person_key, n.meeting_id, n.text, n.created_at, n.read_at
  FROM meeting_notifications n
  LEFT JOIN meetings m ON m.id = n.meeting_id
  CROSS JOIN LATERAL unnest((pg_temp.scoped_person_keys(n.person_key, m.created_in, false))[2:]) AS extra(person_key)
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
