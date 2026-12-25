#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
. ./scripts/staging-paths.sh
# Destructive phases exist only inside an empty GitHub-hosted CI checkout.
[ "${GITHUB_ACTIONS:-}" = true ] && [ -n "${GITHUB_RUN_ID:-}" ] && [ "$stage_project" = "pulseflow-staging-ci-$GITHUB_RUN_ID" ] || { echo "Disposable CI project required" >&2; exit 2; }
[ ! -e "$stage_dir" ] || { echo "Existing installation; refusing" >&2; exit 2; }
sh scripts/staging-up.sh
fixture="$PWD/$stage_dir/dr-test";mkdir -m 700 "$fixture"
proof() { sed -n 's/^KC_BOOTSTRAP_ADMIN_PASSWORD=//p' "$stage_env" | sh scripts/staging-compose.sh run -T --rm --no-deps -v "$fixture:/fixture" -e DR_MODE="$1" staging-check; }
proof save
sh scripts/backup.sh
archive=$(find .local/backups -name 'pulseflow-backup-*.tar.gz' -type f);[ -f "$archive" ]
hash=$(sha256sum "$archive" | cut -d' ' -f1)
# Deliberately nonempty preflight must not disturb service or change data.
if sh scripts/restore.sh "$archive" --target "$stage_project" --sha256 "$hash"; then exit 1; fi
sh scripts/staging-compose.sh down -v
# Restore itself must refuse any preallocated target and provision new volumes.
sh scripts/restore.sh "$archive" --target "$stage_project" --sha256 "$hash"
proof check
