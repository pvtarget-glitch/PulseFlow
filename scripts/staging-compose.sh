#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
. ./scripts/staging-paths.sh
# Do not inherit dev/prod credentials, DOCKER_HOST or COMPOSE_FILE into this project.
exec env -i PATH="$PATH" HOME="$HOME" STAGE_DIR="$stage_dir" docker --context default compose --env-file "$stage_env" --project-name "$stage_project" -f docker-compose.yml -f compose.staging.yml "$@"
