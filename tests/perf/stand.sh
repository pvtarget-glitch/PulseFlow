#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] || { echo "Disposable GitHub-hosted CI only" >&2; exit 2; }
case "${GITHUB_RUN_ID:-}" in ''|*[!0-9]*) exit 2;; esac
export COMPOSE_PROJECT_NAME="pulseflow-perf-ci-$GITHUB_RUN_ID"
[ ! -e .env ] && [ ! -e .local ] || { echo "Fresh checkout required" >&2; exit 2; }
[ -z "$(docker --context default ps -aq --filter label=com.docker.compose.project="$COMPOSE_PROJECT_NAME")" ] || exit 2
[ -z "$(docker --context default volume ls -q --filter label=com.docker.compose.project="$COMPOSE_PROJECT_NAME")" ] || exit 2
umask 077; mkdir .local; printf '%s\n' "$COMPOSE_PROJECT_NAME" > .local/perf-approved
sh infra/scripts/bootstrap.sh
dc(){ docker --context default compose -p "$COMPOSE_PROJECT_NAME" -f docker-compose.yml -f compose.observability.yml "$@"; }
trap 'dc down -v --remove-orphans' EXIT
dc up --build --wait --wait-timeout 600
node tests/perf/account.mjs
load_rc=0
docker run --rm --network host --user "$(id -u):$(id -g)" -v "$PWD/.local/perf-token:/fixture/token:ro" -v "$PWD/tests/perf:/scripts:ro" grafana/k6:1.6.1 run /scripts/load-tasks.k6.js || load_rc=$?
# Obtain a fresh synthetic token; don't confuse latency with token expiry or carried-over per-route limits.
sleep 61;node tests/perf/account.mjs
chaos_rc=0; sh tests/perf/chaos-worker.sh || chaos_rc=$?
node tests/perf/monitoring.mjs
[ "$load_rc" = 0 ] && [ "$chaos_rc" = 0 ]
