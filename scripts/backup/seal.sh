#!/usr/bin/env bash
# Locks a backup to the owner's public key before it leaves the machine, and opens one again.
# The scheme is the one Houzs ERP's .github/actions/seal-artifact uses, so one key pair and one
# set of commands open every system's backups: a random AES-256 key encrypts a tarball, and
# that key is wrapped with the RSA public key (OAEP, SHA-256).
#
#   BACKUP_PUBKEY=<base64 of the public key PEM>  seal.sh check
#   BACKUP_PUBKEY=...                             seal.sh seal <folder> <name> <out dir>
#   BACKUP_PRIVKEY=<private key PEM, or its base64>  seal.sh open <name.tgz.enc> <name.key.enc> <out dir>
#
# check  validates the key and touches nothing. Run it BEFORE reading the database.
# seal   writes <out dir>/<name>.tgz.enc and <name>.key.enc, then deletes <folder>.
# open   unpacks into <out dir>. Only the restore drill and a real restore use it.
set -euo pipefail
mode="${1:?check | seal | open}"
fail() { echo "::error::$*" >&2; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
umask 077

if [ "$mode" = "open" ]; then
  sealed="${2:?the .tgz.enc file}"; wrapped="${3:?the .key.enc file}"; out="${4:?the folder to unpack into}"
  [ -n "${BACKUP_PRIVKEY:-}" ] || fail "BACKUP_PRIVKEY is empty"
  case "$BACKUP_PRIVKEY" in
    *-----BEGIN*) printf '%s\n' "$BACKUP_PRIVKEY" > "$work/private.pem" ;;
    *) printf '%s' "$BACKUP_PRIVKEY" | base64 -d > "$work/private.pem" 2>/dev/null || fail "BACKUP_PRIVKEY is neither a PEM nor its base64" ;;
  esac
  openssl pkeyutl -decrypt -inkey "$work/private.pem" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 \
    -in "$wrapped" -out "$work/data.key" 2>/dev/null || fail "the private key does not open this backup"
  mkdir -p "$out"
  openssl enc -d -aes-256-cbc -pbkdf2 -pass file:"$work/data.key" -in "$sealed" -out "$work/data.tgz" 2>/dev/null || fail "the backup file is damaged"
  tar xzf "$work/data.tgz" -C "$out"
  exit 0
fi

[ -n "${BACKUP_PUBKEY:-}" ] || fail "BACKUP_PUBKEY is empty. A copy of the database never leaves this machine unencrypted."
printf '%s' "$BACKUP_PUBKEY" | base64 -d > "$work/public.pem" 2>/dev/null || fail "BACKUP_PUBKEY is not base64"
openssl pkey -pubin -in "$work/public.pem" -noout 2>/dev/null || fail "BACKUP_PUBKEY is not a public key"
bits="$(openssl pkey -pubin -in "$work/public.pem" -noout -text | sed -n 's/.*(\([0-9]*\) bit).*/\1/p' | head -1)"
if [ -z "$bits" ] || [ "$bits" -lt 2048 ]; then fail "BACKUP_PUBKEY must be an RSA key of at least 2048 bits"; fi
echo "recipient key: RSA $bits bit"
[ "$mode" = "check" ] && exit 0
[ "$mode" = "seal" ] || fail "mode must be check, seal or open"

folder="${2:?the folder to seal}"; name="${3:?the base name}"; out="${4:?the folder to write to}"
[ -d "$folder" ] || fail "nothing to seal: $folder is not there"
mkdir -p "$out"
tar czf "$work/data.tgz" -C "$(dirname "$folder")" "$(basename "$folder")"
openssl rand 32 > "$work/data.key"
openssl enc -aes-256-cbc -pbkdf2 -salt -pass file:"$work/data.key" -in "$work/data.tgz" -out "$out/$name.tgz.enc"
openssl pkeyutl -encrypt -pubin -inkey "$work/public.pem" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 \
  -in "$work/data.key" -out "$out/$name.key.enc"
rm -rf "$folder"
echo "sealed: $name.tgz.enc ($(wc -c < "$out/$name.tgz.enc" | tr -d ' ') bytes) and $name.key.enc"
