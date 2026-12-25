#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
. ./scripts/staging-paths.sh
sh scripts/staging-up.sh
ca=$stage_dir/root.crt
curl --noproxy '*' --cacert "$ca" --resolve staging.pulseflow.local:8443:127.0.0.1 --fail --silent --show-error https://staging.pulseflow.local:8443/health/ready >/dev/null
curl --noproxy '*' --cacert "$ca" --resolve auth.staging.pulseflow.local:8443:127.0.0.1 --fail --silent --show-error https://auth.staging.pulseflow.local:8443/realms/pulseflow/.well-known/openid-configuration >/dev/null
# Password travels on stdin, not via argv, compose config, logs or a build layer.
sed -n 's/^KC_BOOTSTRAP_ADMIN_PASSWORD=//p' "$stage_env" | sh scripts/staging-compose.sh run -T --rm --no-deps staging-check
