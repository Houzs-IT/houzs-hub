#!/usr/bin/env bash
# Loads an opened backup into an EMPTY scratch database on this machine and proves every table
# came back with the row count the backup's own manifest recorded. Used by the monthly
# .github/workflows/backup-restore-drill.yml and by scripts/backup/selftest.sh.
#
#   RESTORE_DB_URL=postgresql://...@127.0.0.1:<port>/<db> scripts/backup/restore-check.sh <opened backup folder>
#
# Refuses any database that is not on this machine, and any database that already has tables in
# the backup's schemas. Prints table names and how many matched: never a row, never a count.
# PG_BIN may name the folder holding psql and pg_restore (same major version as the backup).
set -euo pipefail
: "${RESTORE_DB_URL:?RESTORE_DB_URL is not set}"
folder="${1:?name the opened backup folder}"
fail() { echo "::error::$*" >&2; exit 1; }
case "$RESTORE_DB_URL" in
  *@127.0.0.1[:/]*|*@localhost[:/]*) ;;
  *) fail "the restore check only ever writes to a scratch database on this machine (127.0.0.1)" ;;
esac
bin="${PG_BIN:+$PG_BIN/}"
ask() { "${bin}psql" "$RESTORE_DB_URL" -X -w -q -At -v ON_ERROR_STOP=1 "$@"; }
manifest="$folder/manifest.txt"
[ -s "$manifest" ] || fail "the backup has no manifest, so it cannot be checked"
dump="$(ls "$folder"/*.dump 2>/dev/null | head -1)"
[ -s "$dump" ] || fail "the backup has no dump file"
tab="$(printf '\t')"
field() { awk -F "$tab" -v key="$1" '$1 == key { print $2 }' "$manifest"; }
schemas="$(field schemas)"
expected_tables="$(field tables)"
[ -n "$schemas" ] && [ -n "$expected_tables" ] || fail "the manifest is incomplete"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

existing="$(ask -v schemas="$schemas" <<'SQL'
select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and n.nspname = any(string_to_array(:'schemas', ' '))
SQL
)"
[ "$existing" -eq 0 ] || fail "the target database already has tables in: $schemas. Use an empty one."

# Production runs on Supabase, which has these roles and keeps extensions in their own schema.
ask <<'SQL'
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists extensions;
SQL
ask -c "alter database \"$(ask -c 'select current_database()')\" set search_path = \"\$user\", public, extensions"
skipped=0
while IFS='|' read -r extension schema; do
  [ -n "$extension" ] || continue
  if ! ask -c "create schema if not exists \"$schema\"; create extension if not exists \"$extension\" schema \"$schema\"" > /dev/null 2>&1; then
    skipped=$((skipped + 1))
    echo "extension not available on plain Postgres, skipped: $extension"
  fi
done < "$folder/extensions.txt"

# pg_restore's messages can quote a row, so they go to a file and only object names are shown.
"${bin}pg_restore" --no-owner --no-privileges --dbname="$RESTORE_DB_URL" "$dump" 2> "$work/restore.log" || true
# The scratch database already has a public schema, so that one message is not a finding.
grep 'pg_restore: error:' "$work/restore.log" | grep -v 'schema "public" already exists' > "$work/errors.txt" || true
errors="$(grep -c . "$work/errors.txt" || true)"
if [ "$errors" -gt 0 ]; then
  echo "::warning::pg_restore reported $errors error(s) (objects that need Supabase are expected); the comparison below decides"
  sed -E 's/^pg_restore: error: could not execute query: ERROR: +//' "$work/errors.txt" \
    | grep -E '(already exists|does not exist|is not available|permission denied|must be owner of [a-z ]+ [a-z_."]+)$' | sort | uniq -c | head -40 || true
fi

ask -v schemas="$schemas" -v counts="$work/counts.txt" <<'SQL'
\pset fieldsep '\t'
\o :counts
select format('select %L, count(*) from %I.%I', format('%I.%I', n.nspname, c.relname), n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and n.nspname = any(string_to_array(:'schemas', ' '))
order by 1
\gexec
\o
SQL
awk -F "$tab" '$1 == "table" { print $2 "\t" $3 }' "$manifest" | LC_ALL=C sort > "$work/expected.txt"
LC_ALL=C sort "$work/counts.txt" > "$work/restored.txt"
restored_tables="$(grep -c . "$work/restored.txt" || true)"
listed_tables="$(grep -c . "$work/expected.txt" || true)"

bad=0
if [ "$listed_tables" -ne "$expected_tables" ]; then echo "manifest says $expected_tables tables but lists $listed_tables"; bad=1; fi
if [ "$restored_tables" -ne "$expected_tables" ]; then echo "table count differs: backup $expected_tables, restored $restored_tables"; bad=1; fi
cut -f1 "$work/expected.txt" > "$work/expected-names.txt"
cut -f1 "$work/restored.txt" > "$work/restored-names.txt"
LC_ALL=C comm -23 "$work/expected-names.txt" "$work/restored-names.txt" | sed 's/^/  MISSING    /' > "$work/report.txt"
LC_ALL=C comm -13 "$work/expected-names.txt" "$work/restored-names.txt" | sed 's/^/  UNEXPECTED /' >> "$work/report.txt"
LC_ALL=C join -t "$tab" "$work/expected.txt" "$work/restored.txt" | awk -F "$tab" '$2 != $3 { print "  ROWS DIFFER " $1 }' >> "$work/report.txt"
if [ -s "$work/report.txt" ]; then cat "$work/report.txt"; bad=1; fi
if [ "$bad" -ne 0 ]; then
  fail "the restored database does not match the backup's manifest ($(grep -c . "$work/report.txt" || true) table(s) differ). Do not rely on this backup."
fi
echo "restore check passed: backup of $(field system) taken $(field taken), $restored_tables tables, every row count matches the manifest ($skipped extension(s) skipped, $errors pg_restore message(s))"
