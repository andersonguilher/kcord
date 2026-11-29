#!/usr/bin/env bash
# Daily KCord backup: the database, the uploaded files and the sound effects.
# Each run makes one folder named by date and time; the oldest ones are removed.
# The copies stay on the same disk: they cover mistakes and bad releases, not the
# loss of the server.
set -euo pipefail

shared="${KCORD_SHARED_DIR:-/opt/kafcord/shared}"
target="${KCORD_BACKUP_DIR:-$shared/backups/auto}"
keep="${KCORD_BACKUP_KEEP:-14}"

# The database holds login sessions, so only the owner may read the copies.
umask 077
stamp="$(date +%Y%m%d-%H%M%S)"
work="$target/.partial-$stamp"
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT

# SQLite's own backup is consistent while the app is writing.
sqlite3 "$shared/data/kafcord.sqlite" ".backup '$work/kafcord.sqlite'"
if [ "$(sqlite3 "$work/kafcord.sqlite" 'PRAGMA integrity_check')" != "ok" ]; then
  echo "The database copy failed the integrity check." >&2
  exit 1
fi
gzip "$work/kafcord.sqlite"

# Exit code 1 from tar only means a file changed while it was being read.
archive() {
  local name="$1" parent="$2" folder="$3" status=0
  [ -d "$parent/$folder" ] || return 0
  tar -czf "$work/$name.tgz" -C "$parent" "$folder" || status=$?
  [ "$status" -le 1 ] || return "$status"
  gzip -t "$work/$name.tgz"
}
archive uploads "$shared" uploads
archive soundboard "$shared/data" soundboard

mv "$work" "$target/$stamp"
trap - EXIT

# Only folders this script names (they start with the year) are ever removed.
find "$target" -mindepth 1 -maxdepth 1 -type d -name '20??????-??????' | sort | head -n "-$keep" | xargs -r rm -rf --

echo "Backup written to $target/$stamp ($(du -sh "$target/$stamp" | cut -f1))."
