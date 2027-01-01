#!/usr/bin/env bash
# Installs the PostgreSQL client of one major version on a GitHub runner (Ubuntu), from the
# PostgreSQL project's own package source. pg_dump refuses a server newer than itself, and an
# older pg_restore cannot read a newer dump, so the client always matches the server.
#
#   scripts/backup/install-pg-client.sh <major>     then use /usr/lib/postgresql/<major>/bin
set -euo pipefail
major="${1:?name the major version}"
case "$major" in 1[3-9]|2[0-9]) ;; *) echo "::error::unexpected PostgreSQL major version: $major" >&2; exit 1 ;; esac
if [ -x "/usr/lib/postgresql/$major/bin/pg_dump" ]; then exit 0; fi
sudo install -d /usr/share/postgresql-common/pgdg
sudo curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(lsb_release -cs)-pgdg main" \
  | sudo tee /etc/apt/sources.list.d/pgdg.list > /dev/null
sudo apt-get update -qq
sudo apt-get install -y -qq "postgresql-client-$major"
