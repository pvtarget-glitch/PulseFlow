#!/bin/sh
set -eu
umask 077
mkdir -p .local
if [ ! -f .env ]; then
 tmp=$(mktemp .local/env.XXXXXX); trap 'rm -f "$tmp"' EXIT
 for k in POSTGRES_PASSWORD PG_APP_PASSWORD MONGO_APP_PASSWORD KC_DB_PASSWORD MONGO_PASSWORD REDIS_PASSWORD MINIO_ROOT_PASSWORD S3_APP_SECRET INTERNAL_HMAC WEBHOOK_HMAC KC_BOOTSTRAP_ADMIN_PASSWORD; do printf '%s=%s\n' "$k" "$(openssl rand -hex 32)" >> "$tmp"; done
 uid=$(id -u); gid=$(id -g); if [ "$uid" = 0 ]; then uid=1000; gid=1000; fi
 printf 'LOCAL_UID=%s\nLOCAL_GID=%s\nTELEGRAM_BOT_TOKEN=\n' "$uid" "$gid" >> "$tmp"; mv "$tmp" .env
fi
[ -s .local/keys/current ] || sh infra/scripts/gen-keys.sh
if [ ! -s .local/realm.json ]; then
 python3 - <<'PY'
import json,secrets,os
from pathlib import Path
r=json.loads(Path('infra/keycloak/realm-export.json').read_text()); accounts=[]
for u in r['users']:
 p=secrets.token_urlsafe(24);u['credentials']=[dict(type='password',value=p,temporary=False)];accounts.append(u['username']+' '+p)
Path('.local/demo-accounts').write_text(chr(10).join(accounts)+chr(10));Path('.local/realm.tmp').write_text(json.dumps(r));os.replace('.local/realm.tmp','.local/realm.json');os.chmod('.local/realm.json',0o644)
PY
fi
if [ "$(id -u)" = 0 ]; then chown -R 1000:1000 .local/keys; fi

# Repair the line delimiters from pre-release bootstraps without rotating either account.
python3 - <<'REPAIR'
from pathlib import Path
import os
p=Path('.local/demo-accounts')
if p.is_file():
 b=p.read_bytes()
 if bytes((92,110)) in b:
  tmp=p.with_name('accounts.repair');tmp.write_bytes(b.replace(bytes((92,110)),bytes([10])));os.chmod(tmp,0o600);os.replace(tmp,p)
REPAIR

sh infra/scripts/observability-secrets.sh .env .local
