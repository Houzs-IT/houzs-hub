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
-- Attendees and notifications go to every chosen row; one-person columns take one.
-- Keys with no person row stay as they are.
--
-- SAFETY, all in this one transaction:
--   a. BACKUP first: meeting_bak_030_* hold the original keys of every column this rewrites (plus
--      meeting_files.mime_type for 031). RLS on, no policies, no grants to anon / authenticated.
--      Created only if missing, so a re-run never overwrites the first copy.
--   b. GATE: if a control column (meetings.organizer / booked_by, meeting_links.created_by / host_keys)
--      would be a guess (rule 3 with two or more ERP systems holding that email, and none of them the
--      meeting's own), it raises an exception with counts only. One exception: a guessed organizer whose
--      booker resolves cleanly becomes the booker, and every candidate for the organizer's email is added
--      as an attendee (counted as "organizer fallbacks to the booker"). The whole transaction, backup included,
--      rolls back, so the deploy stops before the Worker deploy and nothing changes.
--   c. NOTICE with counts only (rows rewritten per column, email keys left unresolved). No emails or names
--      are ever printed: the deploy log is public.
-- RE-RUN: safe. scripts/post-deploy.mjs runs it again right after the Worker deploy that applied it (only
-- within an hour of applying), so email keys the old Worker wrote in that window are re-mapped too. The gate
-- applies to the re-run as well.
--
-- ROLLBACK: redeploy the previous Worker first, then run the block below (strip the leading "-- "). It puts
-- back every backed-up row as it was before 030 (file types stay safe; see the separate block below). Later changes
-- to those same columns of those same rows are overwritten; attendees of the backed-up meetings are reset
-- to the backed-up list; notification copies 030 added are deleted.
-- ROLLBACK SQL BEGIN
-- BEGIN;
-- UPDATE meetings m SET organizer = b.organizer, booked_by = b.booked_by FROM meeting_bak_030_meetings b WHERE m.id = b.id;
-- DELETE FROM meeting_attendees WHERE meeting_id IN (SELECT id FROM meeting_bak_030_meetings);
-- INSERT INTO meeting_attendees (meeting_id, person_key) SELECT b.meeting_id, b.person_key FROM meeting_bak_030_meeting_attendees b WHERE EXISTS (SELECT 1 FROM meetings m WHERE m.id = b.meeting_id) ON CONFLICT DO NOTHING;
-- DELETE FROM meeting_notifications n WHERE n.id > (SELECT coalesce(max(id), 0) FROM meeting_bak_030_meeting_notifications) AND EXISTS (SELECT 1 FROM meeting_bak_030_meeting_notifications b WHERE b.meeting_id IS NOT DISTINCT FROM n.meeting_id AND b.created_at = n.created_at AND b.text_md5 = md5(n.text));
-- UPDATE meeting_notifications n SET person_key = b.person_key FROM meeting_bak_030_meeting_notifications b WHERE n.id = b.id;
-- UPDATE meeting_history h SET who = b.who FROM meeting_bak_030_meeting_history b WHERE h.id = b.id;
-- UPDATE meeting_files f SET uploaded_by = b.uploaded_by FROM meeting_bak_030_meeting_files b WHERE f.id = b.id;
-- UPDATE meeting_admin_log l SET who = b.who FROM meeting_bak_030_meeting_admin_log b WHERE l.id = b.id;
-- UPDATE meeting_rooms r SET updated_by = b.updated_by FROM meeting_bak_030_meeting_rooms b WHERE r.id = b.id;
-- UPDATE meeting_links l SET created_by = b.created_by, host_keys = b.host_keys FROM meeting_bak_030_meeting_links b WHERE l.id = b.id;
-- UPDATE meeting_people p SET person_key = b.person_key FROM meeting_bak_030_meeting_people b WHERE p.system_code = b.system_code AND p.external_id = b.external_id;
-- COMMIT;
-- ROLLBACK SQL END
-- Not part of the rollback: the old file types are what let a file run as script (IT-02). Only if they are
-- truly needed back, run this on its own:
--   UPDATE meeting_files f SET mime_type = b.mime_type FROM meeting_bak_030_meeting_files b WHERE f.id = b.id;
-- Drop the meeting_bak_030_* tables once the new identities are confirmed.

CREATE TABLE IF NOT EXISTS meeting_bak_030_meetings AS SELECT id, organizer, booked_by FROM meetings;
CREATE TABLE IF NOT EXISTS meeting_bak_030_meeting_attendees AS SELECT meeting_id, person_key FROM meeting_attendees;
CREATE TABLE IF NOT EXISTS meeting_bak_030_meeting_notifications AS SELECT id, person_key, meeting_id, created_at, md5(text) AS text_md5 FROM meeting_notifications;
CREATE TABLE IF NOT EXISTS meeting_bak_030_meeting_history AS SELECT id, who FROM meeting_history;
CREATE TABLE IF NOT EXISTS meeting_bak_030_meeting_files AS SELECT id, uploaded_by, mime_type FROM meeting_files;
CREATE TABLE IF NOT EXISTS meeting_bak_030_meeting_admin_log AS SELECT id, who FROM meeting_admin_log;
CREATE TABLE IF NOT EXISTS meeting_bak_030_meeting_rooms AS SELECT id, updated_by FROM meeting_rooms;
CREATE TABLE IF NOT EXISTS meeting_bak_030_meeting_links AS SELECT id, created_by, host_keys FROM meeting_links;
CREATE TABLE IF NOT EXISTS meeting_bak_030_meeting_people AS SELECT system_code, external_id, person_key FROM meeting_people;

DO $$
DECLARE
  backup_table TEXT;
  api_role TEXT;
BEGIN
  FOREACH backup_table IN ARRAY ARRAY['meetings', 'meeting_attendees', 'meeting_notifications', 'meeting_history', 'meeting_files',
                                      'meeting_admin_log', 'meeting_rooms', 'meeting_links', 'meeting_people'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', 'meeting_bak_030_' || backup_table);
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
        EXECUTE format('REVOKE ALL ON %I FROM %I', 'meeting_bak_030_' || backup_table, api_role);
      END IF;
    END LOOP;
  END LOOP;
END $$;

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

-- One-person value that would be a guess: no row in the meeting's own system (and not rule 1), and two or
-- more ERP systems hold the email.
CREATE OR REPLACE FUNCTION pg_temp.is_guess(old_key TEXT, home_system TEXT, prefer_hub BOOLEAN) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1)
    AND NOT coalesce($3 AND $2 = 'IT' AND EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1 AND m.system_code = 'IT'), false)
    AND NOT coalesce($2 <> 'IT' AND EXISTS (SELECT 1 FROM person_key_map m WHERE m.old_key = $1 AND m.system_code = $2), false)
    AND (SELECT count(*) FROM person_key_map m WHERE m.old_key = $1 AND m.system_code <> 'IT') > 1
$$;

-- An organizer that would be a guess falls back to the booker, when the booker resolves without a guess to a
-- person key (the booker really took part: they made the booking). Every candidate for the organizer's email
-- is still added as an attendee, so the real organizer keeps the meeting.
CREATE OR REPLACE FUNCTION pg_temp.organizer_falls_back(organizer TEXT, booked_by TEXT, home_system TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT pg_temp.is_guess($1, $3, $1 = $2)
    AND NOT pg_temp.is_guess($2, $3, true)
    AND pg_temp.scoped_person_key($2, $3, true) NOT LIKE '%@%'
$$;

DO $$
DECLARE
  organizer_guesses INTEGER;
  organizer_fallbacks INTEGER;
  booker_guesses INTEGER;
  link_creator_guesses INTEGER;
  link_host_guesses INTEGER;
  label_guesses INTEGER;
  unresolved INTEGER;
BEGIN
  SELECT count(*) INTO organizer_fallbacks FROM meetings WHERE pg_temp.organizer_falls_back(organizer, booked_by, created_in);
  SELECT count(*) INTO organizer_guesses FROM meetings
  WHERE pg_temp.is_guess(organizer, created_in, organizer = booked_by) AND NOT pg_temp.organizer_falls_back(organizer, booked_by, created_in);
  SELECT count(*) INTO booker_guesses FROM meetings WHERE pg_temp.is_guess(booked_by, created_in, true);
  SELECT count(*) INTO link_creator_guesses FROM meeting_links WHERE pg_temp.is_guess(created_by, created_in, false);
  SELECT count(*) INTO link_host_guesses FROM meeting_links l CROSS JOIN LATERAL unnest(l.host_keys) AS host(key) WHERE pg_temp.is_guess(host.key, l.created_in, false);
  IF organizer_guesses + booker_guesses + link_creator_guesses + link_host_guesses > 0 THEN
    RAISE EXCEPTION '[030] stopped, nothing changed: % meeting control value(s) would be a guess between companies (organizer %, booked_by %, link creator %, link host %). Run the read-only preview (Q1, ambiguous rows) to see which.',
      organizer_guesses + booker_guesses + link_creator_guesses + link_host_guesses, organizer_guesses, booker_guesses, link_creator_guesses, link_host_guesses;
  END IF;

  SELECT
    (SELECT count(*) FROM meeting_history h WHERE pg_temp.is_guess(h.who, (SELECT m.created_in FROM meetings m WHERE m.id = h.meeting_id), false))
    + (SELECT count(*) FROM meeting_files f WHERE pg_temp.is_guess(f.uploaded_by, (SELECT m.created_in FROM meetings m WHERE m.id = f.meeting_id), false))
    + (SELECT count(*) FROM meeting_admin_log WHERE pg_temp.is_guess(who, NULL, false))
    + (SELECT count(*) FROM meeting_rooms WHERE pg_temp.is_guess(updated_by, NULL, false))
  INTO label_guesses;
  SELECT count(DISTINCT ref.key) INTO unresolved FROM (
              SELECT organizer AS key FROM meetings
    UNION ALL SELECT booked_by FROM meetings
    UNION ALL SELECT person_key FROM meeting_attendees
    UNION ALL SELECT person_key FROM meeting_notifications
    UNION ALL SELECT who FROM meeting_history
    UNION ALL SELECT uploaded_by FROM meeting_files
    UNION ALL SELECT who FROM meeting_admin_log
    UNION ALL SELECT updated_by FROM meeting_rooms
    UNION ALL SELECT created_by FROM meeting_links
    UNION ALL SELECT unnest(host_keys) FROM meeting_links
  ) ref WHERE ref.key LIKE '%@%' AND ref.key NOT IN (SELECT old_key FROM person_key_map);

  RAISE NOTICE '[030] rewriting: organizer %, booked_by %, organizer fallbacks to the booker %, attendees %, notifications %, history %, files %, admin log %, rooms %, link creator %, link hosts %, person rows %; attribution-only guesses %; email keys left unresolved %',
    (SELECT count(*) FROM meetings WHERE organizer IN (SELECT old_key FROM person_key_map)),
    (SELECT count(*) FROM meetings WHERE booked_by IN (SELECT old_key FROM person_key_map)),
    organizer_fallbacks,
    (SELECT count(*) FROM meeting_attendees WHERE person_key IN (SELECT old_key FROM person_key_map)),
    (SELECT count(*) FROM meeting_notifications WHERE person_key IN (SELECT old_key FROM person_key_map)),
    (SELECT count(*) FROM meeting_history WHERE who IN (SELECT old_key FROM person_key_map)),
    (SELECT count(*) FROM meeting_files WHERE uploaded_by IN (SELECT old_key FROM person_key_map)),
    (SELECT count(*) FROM meeting_admin_log WHERE who IN (SELECT old_key FROM person_key_map)),
    (SELECT count(*) FROM meeting_rooms WHERE updated_by IN (SELECT old_key FROM person_key_map)),
    (SELECT count(*) FROM meeting_links WHERE created_by IN (SELECT old_key FROM person_key_map)),
    (SELECT count(*) FROM meeting_links l CROSS JOIN LATERAL unnest(l.host_keys) AS host(key) WHERE host.key IN (SELECT old_key FROM person_key_map)),
    (SELECT count(*) FROM meeting_people WHERE person_key <> system_code || ':' || external_id),
    label_guesses, unresolved;
END $$;

INSERT INTO meeting_attendees (meeting_id, person_key)
  SELECT m.id, candidate.person_key
  FROM meetings m CROSS JOIN LATERAL unnest(pg_temp.scoped_person_keys(m.organizer, m.created_in, false)) AS candidate(person_key)
  WHERE pg_temp.organizer_falls_back(m.organizer, m.booked_by, m.created_in)
  ON CONFLICT DO NOTHING;

UPDATE meetings SET
  organizer = CASE
    WHEN pg_temp.organizer_falls_back(organizer, booked_by, created_in) THEN pg_temp.scoped_person_key(booked_by, created_in, true)
    ELSE pg_temp.scoped_person_key(organizer, created_in, organizer = booked_by)
  END,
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
