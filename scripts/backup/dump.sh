#!/usr/bin/env bash
# One consistent copy of the schemas this application owns, with the row count of every table
# beside it, ready for scripts/backup/seal.sh. Used by .github/workflows/nightly-db-backup.yml
# and, against a local database, by scripts/backup/selftest.sh. docs/db-restore-runbook.md.
#
#   DB_URL=<connection string> SYSTEM=<name> SCHEMAS="public ..." scripts/backup/dump.sh <out dir>
#
#   SCHEMAS           schemas that must exist; the run fails if one is missing
#   OPTIONAL_SCHEMAS  schemas that are included when the database has them and this login can read them
#   PG_BIN            folder holding psql and pg_dump (default: PATH)
#   BACKUP_INSTALL_PG_CLIENT=1   on a GitHub runner: install the client of the server's major version
#
# Writes <out dir>/<SYSTEM>-<UTC time>.dump (pg_dump custom format, compressed, owners and
# grants kept so the restore can choose), manifest.txt and extensions.txt. The dump and the
# counts are read inside ONE snapshot, so a row written while the dump runs cannot make the
# manifest disagree with it. Prints sizes only: never rows, never the connection string.
set -euo pipefail
: "${DB_URL:?DB_URL is not set}"
: "${SYSTEM:?SYSTEM is not set}"
: "${SCHEMAS:?SCHEMAS is not set}"
out="${1:?name the folder to write to}"
here="$(cd "$(dirname "$0")" && pwd)"
fail() { echo "::error::$*" >&2; exit 1; }

# GitHub runners have no IPv6, and Supabase's direct host (db.<ref>.supabase.co) is IPv6 only.
# The pooler's port 6543 hands every statement to a different connection, which pg_dump cannot
# use; the same host and login on port 5432 is the session pooler.
case "$DB_URL" in
  *@db.*.supabase.co*) fail "the database URL is Supabase's direct host, which GitHub runners cannot reach. Use the Session pooler connection string." ;;
esac
DB_URL="$(printf '%s' "$DB_URL" | sed -E 's#(\.pooler\.supabase\.com):6543#\1:5432#')"
export DB_URL

bin="${PG_BIN:+$PG_BIN/}"
ask() { "${bin}psql" "$DB_URL" -X -w -q -At -v ON_ERROR_STOP=1 "$@"; }

# A failed connection names the host and the login, so only the server's own reason is shown.
if ! version_num="$(ask -c 'show server_version_num' 2> "${TMPDIR:-/tmp}/backup-connect.$$")"; then
  reason="$(sed -E 's/.*(FATAL|failed): *//; s/"[^"]*"/"..."/g' "${TMPDIR:-/tmp}/backup-connect.$$" | head -1)"
  rm -f "${TMPDIR:-/tmp}/backup-connect.$$"
  fail "could not connect to the database: ${reason:-no reason given}"
fi
rm -f "${TMPDIR:-/tmp}/backup-connect.$$"
major="$((version_num / 10000))"
if [ "${BACKUP_INSTALL_PG_CLIENT:-}" = "1" ]; then
  bash "$here/install-pg-client.sh" "$major"
  bin="/usr/lib/postgresql/$major/bin/"
fi
client_major="$("${bin}pg_dump" --version | sed -E 's/.* ([0-9]+)\..*/\1/')"
[ "$client_major" -ge "$major" ] || fail "pg_dump is version $client_major, the server is $major: pg_dump refuses a newer server"

present="$(ask -v wanted="$SCHEMAS ${OPTIONAL_SCHEMAS:-}" <<'SQL'
select nspname from pg_namespace where nspname = any(string_to_array(:'wanted', ' ')) order by 1
SQL
)"
schemas=""
for s in $SCHEMAS; do
  printf '%s\n' "$present" | grep -qx "$s" || fail "schema $s is not in the database, so this is not the database of $SYSTEM"
  schemas="$schemas $s"
done
# An optional schema is taken only when this login can read all of it: one table it may not
# read would fail the whole dump, and the application's own schemas matter more.
readable="$(ask -v wanted="${OPTIONAL_SCHEMAS:-}" <<'SQL'
select n.nspname from pg_namespace n
where n.nspname = any(string_to_array(:'wanted', ' ')) and has_schema_privilege(n.oid, 'usage')
  and not exists (
    select 1 from pg_class c where c.relnamespace = n.oid and (
      (c.relkind in ('r', 'p') and not has_table_privilege(c.oid, 'select'))
      or (c.relkind = 'S' and not has_sequence_privilege(c.oid, 'select'))
      or (c.relkind in ('r', 'p') and c.relrowsecurity and not pg_has_role(c.relowner, 'usage')
          and not (select rolbypassrls or rolsuper from pg_roles where rolname = current_user))))
order by 1
SQL
)"
for s in ${OPTIONAL_SCHEMAS:-}; do
  if printf '%s\n' "$readable" | grep -qx "$s"; then schemas="$schemas $s"
  elif printf '%s\n' "$present" | grep -qx "$s"; then echo "::warning::schema $s is in the database but this login cannot read all of it, so it is NOT in this backup"
  fi
done
schemas="${schemas# }"

# Anything else that is not Postgres' or Supabase's own is said out loud: a schema added later
# must not stay out of the backup without anybody noticing.
others="$(ask -v dumped="$schemas" <<'SQL'
select coalesce(string_agg(nspname, ' ' order by nspname), '') from pg_namespace
where nspname !~ '^pg_' and nspname <> 'information_schema'
  and nspname <> all(string_to_array(:'dumped', ' '))
  and nspname not in ('auth', 'storage', 'realtime', '_realtime', 'vault', 'extensions', 'graphql', 'graphql_public',
    'pgbouncer', 'pgsodium', 'pgsodium_masks', 'net', 'cron', 'supabase_functions', 'supabase_migrations', '_analytics', 'pgmq')
SQL
)"
[ -z "$others" ] || echo "::warning::schema(s) in the database that this backup leaves out: $others. Add them to SCHEMAS in the workflow if the application owns them."

mkdir -p "$out"
stamp="$(date -u +%Y-%m-%dT%H%MZ)"
name="$SYSTEM-$stamp"
schema_args=""
for s in $schemas; do schema_args="$schema_args --schema=$s"; done

ask -c "select e.extname || '|' || n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname <> 'plpgsql' order by 1" > "$out/extensions.txt"

# The session below holds one snapshot open. pg_dump reads through it (--snapshot) and the
# counts are taken in the same transaction, so both describe the same instant.
export BACKUP_PG_DUMP="${bin}pg_dump" BACKUP_SCHEMA_ARGS="$schema_args" BACKUP_DUMP_FILE="$out/$name.dump"
rm -f "$out/counts.txt" "$BACKUP_DUMP_FILE.ok"
ask -v schemas="$schemas" -v counts="$out/counts.txt" <<'SQL'
begin transaction isolation level repeatable read read only;
set local statement_timeout = 0;
set local row_security = off;
select pg_export_snapshot() as snap \gset
\setenv BACKUP_SNAPSHOT :snap
\! "$BACKUP_PG_DUMP" "$DB_URL" --no-password --snapshot="$BACKUP_SNAPSHOT" --format=custom --compress=6 $BACKUP_SCHEMA_ARGS --file="$BACKUP_DUMP_FILE" && touch "$BACKUP_DUMP_FILE.ok"
\pset fieldsep '\t'
\o :counts
select format('select %L, count(*) from %I.%I', format('%I.%I', n.nspname, c.relname), n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and n.nspname = any(string_to_array(:'schemas', ' '))
order by 1
\gexec
\o
commit;
SQL
[ -e "$BACKUP_DUMP_FILE.ok" ] || fail "pg_dump did not finish, nothing stored"
rm -f "$BACKUP_DUMP_FILE.ok"
[ -s "$BACKUP_DUMP_FILE" ] || fail "the dump is empty, nothing stored"

tables="$(grep -c . "$out/counts.txt" || true)"
[ "$tables" -gt 0 ] || fail "no table found in: $schemas"
{
  printf 'system\t%s\n' "$SYSTEM"
  printf 'taken\t%s\n' "$stamp"
  printf 'server_version_num\t%s\n' "$version_num"
  printf 'schemas\t%s\n' "$schemas"
  printf 'tables\t%s\n' "$tables"
  sed "s/^/table$(printf '\t')/" "$out/counts.txt"
} > "$out/manifest.txt"
rm -f "$out/counts.txt"

echo "BACKUP_NAME=$name"
echo "dump: $(wc -c < "$BACKUP_DUMP_FILE" | tr -d ' ') bytes, schemas: $schemas, tables: $tables, extensions: $(grep -c . "$out/extensions.txt" || true), server major: $major"
