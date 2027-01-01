#!/usr/bin/env bash
# The private R2 bucket that holds every system's backups, each under its own prefix:
#   <system>/daily/<YYYY-MM-DD>/<name>.tgz.enc + .key.enc     one folder a night
#   <system>/monthly/<YYYY-MM>/<name>.tgz.enc + .key.enc      the first backup of each month
# How long each is kept is the bucket's lifecycle rules (docs/db-restore-runbook.md), not this
# script: a job that can delete backups is one more way to lose them.
#
#   r2.sh put <sealed dir> <system>       upload, read every file back and compare, warn on a missing rule
#   r2.sh newest <system> <out dir>       download the newest night's two files
#
# Needs AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, R2_ACCOUNT, R2_BUCKET. Only ciphertext goes up.
set -euo pipefail
mode="${1:?put | newest}"
: "${R2_ACCOUNT:?R2_ACCOUNT is not set}"
: "${R2_BUCKET:?R2_BUCKET is not set}"
fail() { echo "::error::$*" >&2; exit 1; }
# The two checksum settings are Cloudflare's documented setting for aws-cli with R2.
export AWS_DEFAULT_REGION=auto AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
endpoint="https://${R2_ACCOUNT}.r2.cloudflarestorage.com"
s3() { aws "$@" --endpoint-url "$endpoint"; }
digest() { openssl dgst -sha256 -r "$1" | cut -d' ' -f1; }
folders() { s3 s3 ls "s3://${R2_BUCKET}/$1" | awk '$1 == "PRE" { print $2 }' | tr -d '/' | sort; }
days_ago() { date -u -d "$1 days ago" +%Y-%m-%d 2>/dev/null || date -u -v-"$1"d +%Y-%m-%d; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Stored, then read back and compared: a copy that cannot be read is not a backup.
put_and_read_back() {
  local file="$1" key="$2"
  s3 s3 cp "$file" "s3://${R2_BUCKET}/$key" --only-show-errors
  s3 s3 cp "s3://${R2_BUCKET}/$key" "$work/read-back" --only-show-errors
  local sent stored
  sent="$(digest "$file")"; stored="$(digest "$work/read-back")"
  rm -f "$work/read-back"
  [ "$sent" = "$stored" ] || fail "$key: what R2 holds is not what was sent (sha256 differs)"
  echo "read back and compared: $key"
}

if [ "$mode" = "put" ]; then
  sealed="${2:?the folder of sealed files}"; system="${3:?the system name}"
  count=0
  for file in "$sealed"/*.enc; do
    [ -s "$file" ] || fail "$file is empty"
    count=$((count + 1))
  done
  [ "$count" -eq 2 ] || fail "expected 2 encrypted files, found $count"
  stamp="$(basename "$(ls "$sealed"/*.tgz.enc)" .tgz.enc)"
  stamp="${stamp#"$system"-}"
  day="${stamp:0:10}"; month="${stamp:0:7}"
  for file in "$sealed"/*.enc; do put_and_read_back "$file" "$system/daily/$day/$(basename "$file")"; done
  if [ -z "$(s3 s3 ls "s3://${R2_BUCKET}/$system/monthly/$month/" 2>/dev/null || true)" ]; then
    for file in "$sealed"/*.enc; do put_and_read_back "$file" "$system/monthly/$month/$(basename "$file")"; done
    echo "::notice::kept as the monthly copy: $system/monthly/$month/"
  fi
  echo "::notice::backup stored: $system/daily/$day/ ($count encrypted files, read back and compared)"

  old_daily="$(folders "$system/daily/" | awk -v cutoff="$(days_ago 35)" 'NF && $0 < cutoff' | grep -c . || true)"
  old_monthly="$(folders "$system/monthly/" | awk -v cutoff="$(days_ago 400 | cut -c1-7)" 'NF && $0 < cutoff' | grep -c . || true)"
  echo "nights stored: $(folders "$system/daily/" | grep -c . || true), months stored: $(folders "$system/monthly/" | grep -c . || true)"
  [ "$old_daily" -eq 0 ] || echo "::warning::$old_daily night(s) older than 35 days are still in $system/daily/: the 30-day lifecycle rule is missing (docs/db-restore-runbook.md)"
  [ "$old_monthly" -eq 0 ] || echo "::warning::$old_monthly month(s) older than 400 days are still in $system/monthly/: the 12-month lifecycle rule is missing (docs/db-restore-runbook.md)"
  exit 0
fi

[ "$mode" = "newest" ] || fail "mode must be put or newest"
system="${2:?the system name}"; out="${3:?the folder to download into}"
day="$(folders "$system/daily/" | tail -1)"
[ -n "$day" ] || fail "no backup of $system is in the bucket"
sealed_name="$(s3 s3 ls "s3://${R2_BUCKET}/$system/daily/$day/" | awk '{ print $4 }' | grep '\.tgz\.enc$' | sort | tail -1)"
[ -n "$sealed_name" ] || fail "$system/daily/$day/ holds no backup file"
base="${sealed_name%.tgz.enc}"
mkdir -p "$out"
s3 s3 cp "s3://${R2_BUCKET}/$system/daily/$day/$base.tgz.enc" "$out/$base.tgz.enc" --only-show-errors
s3 s3 cp "s3://${R2_BUCKET}/$system/daily/$day/$base.key.enc" "$out/$base.key.enc" --only-show-errors
echo "BACKUP_NAME=$base"
echo "newest backup: $system/daily/$day/$base"
