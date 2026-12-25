#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
. ./scripts/staging-paths.sh
umask 077
mkdir -p $stage_dir
if [ ! -f $stage_env ]; then
  tmp=$(mktemp $stage_dir/env.XXXXXX); trap 'rm -f "$tmp"' EXIT
  for k in POSTGRES_PASSWORD PG_APP_PASSWORD MONGO_APP_PASSWORD KC_DB_PASSWORD MONGO_PASSWORD REDIS_PASSWORD MINIO_ROOT_PASSWORD S3_APP_SECRET INTERNAL_HMAC WEBHOOK_HMAC KC_BOOTSTRAP_ADMIN_PASSWORD; do printf '%s=%s\n' "$k" "$(openssl rand -hex 32)" >> "$tmp"; done
  u=$(id -u); g=$(id -g); if [ "$u" = 0 ]; then u=1000; g=1000; fi
  printf 'LOCAL_UID=%s\nLOCAL_GID=%s\n' "$u" "$g" >> "$tmp"; mv "$tmp" $stage_env
fi
sh infra/scripts/observability-secrets.sh "$stage_env" "$stage_dir"
[ -s $stage_dir/keys/current ] || sh infra/scripts/gen-keys.sh $stage_dir/keys
if [ "$(id -u)" = 0 ]; then chown -R 1000:1000 $stage_dir/keys; fi
[ -s $stage_dir/realm.json ] || python3 infra/scripts/production-realm.py https://staging.pulseflow.local:8443 $stage_dir/realm.json
cp infra/caddy/Caddyfile.staging $stage_dir/Caddyfile
sh scripts/staging-compose.sh up -d --no-deps caddy
i=0
until sh scripts/staging-compose.sh exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > $stage_dir/root.tmp 2>/dev/null; do i=$((i+1)); [ "$i" -lt 45 ] || exit 1; sleep 1; done
openssl x509 -in $stage_dir/root.tmp -noout >/dev/null
# Origin-bound verification uses this public certificate only. Never copy a CA private key.
chmod 644 $stage_dir/root.tmp
mv $stage_dir/root.tmp $stage_dir/root.crt
sh scripts/staging-compose.sh up --build --wait --wait-timeout 600
