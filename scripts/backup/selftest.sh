#!/usr/bin/env bash
# Proves the whole chain on a database on this machine: dump, seal with a throwaway key pair,
# open, restore into a scratch database, compare with the manifest. Then proves the comparison
# can fail, by checking the same backup against a manifest with one count changed.
#
#   SOURCE_DB_URL=postgresql://user:pass@127.0.0.1:5432/db SYSTEM=<name> SCHEMAS="public" scripts/backup/selftest.sh
#
# Only ever a local database: the source is read, two scratch databases are made beside it and
# dropped again, and the key pair lives in a temporary folder that is deleted at the end.
set -euo pipefail
: "${SOURCE_DB_URL:?SOURCE_DB_URL is not set}"
case "$SOURCE_DB_URL" in
  *@127.0.0.1[:/]*|*@localhost[:/]*) ;;
  *) echo "the self test only runs against a database on this machine" >&2; exit 1 ;;
esac
here="$(cd "$(dirname "$0")" && pwd)"
bin="${PG_BIN:+$PG_BIN/}"
work="$(mktemp -d)"
server="${SOURCE_DB_URL%/*}"
scratch="backup_selftest_$$"
admin() { "${bin}psql" "$SOURCE_DB_URL" -X -w -q -At -v ON_ERROR_STOP=1 -c "$1"; }
cleanup() {
  admin "drop database if exists ${scratch}_a" || true
  admin "drop database if exists ${scratch}_b" || true
  rm -rf "$work"
}
trap cleanup EXIT

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$work/private.pem" 2>/dev/null
BACKUP_PUBKEY="$(openssl pkey -in "$work/private.pem" -pubout | base64 | tr -d '\n')"
BACKUP_PRIVKEY="$(base64 < "$work/private.pem" | tr -d '\n')"
export BACKUP_PUBKEY

bash "$here/seal.sh" check
DB_URL="$SOURCE_DB_URL" bash "$here/dump.sh" "$work/backup" | tee "$work/dump.out"
name="$(sed -n 's/^BACKUP_NAME=//p' "$work/dump.out")"
bash "$here/seal.sh" seal "$work/backup" "$name" "$work/sealed"
[ ! -e "$work/backup" ] || { echo "FAIL: the plaintext dump is still on disk after sealing" >&2; exit 1; }
if LC_ALL=C grep -q 'PGDMP' "$work/sealed/$name.tgz.enc"; then echo "FAIL: the sealed file is not encrypted" >&2; exit 1; fi
if BACKUP_PRIVKEY="" bash "$here/seal.sh" open "$work/sealed/$name.tgz.enc" "$work/sealed/$name.key.enc" "$work/never" 2>/dev/null; then
  echo "FAIL: the backup opened without the private key" >&2; exit 1
fi

BACKUP_PRIVKEY="$BACKUP_PRIVKEY" bash "$here/seal.sh" open "$work/sealed/$name.tgz.enc" "$work/sealed/$name.key.enc" "$work/opened"
admin "create database ${scratch}_a"
RESTORE_DB_URL="$server/${scratch}_a" bash "$here/restore-check.sh" "$work/opened/backup"

# One count changed in the manifest: the check must now refuse.
tab="$(printf '\t')"
awk -F "$tab" 'BEGIN { OFS = FS } $1 == "table" && !done { $3 = $3 + 1; done = 1 } { print }' "$work/opened/backup/manifest.txt" > "$work/manifest.changed"
cp "$work/manifest.changed" "$work/opened/backup/manifest.txt"
admin "create database ${scratch}_b"
if RESTORE_DB_URL="$server/${scratch}_b" bash "$here/restore-check.sh" "$work/opened/backup" > "$work/refused.out" 2>&1; then
  echo "FAIL: a changed row count was not noticed" >&2; exit 1
fi
grep -q 'ROWS DIFFER' "$work/refused.out" || { echo "FAIL: the refusal did not name the table" >&2; exit 1; }
echo "self test passed: dump, seal, open, restore and compare agree, and a changed count is refused"
