#!/usr/bin/env python3
"""Generate a realm without demonstration accounts. No network access or deployment."""
import json, os, sys
from pathlib import Path
from urllib.parse import urlsplit
if len(sys.argv) != 3:
    raise SystemExit("usage: python3 infra/scripts/production-realm.py https://gateway.example.org output.json")
u = urlsplit(sys.argv[1])
if u.scheme != "https" or not u.hostname or u.username or u.password or u.path not in ("", "/") or u.query or u.fragment:
    raise SystemExit("A clean public HTTPS gateway origin is required.")
target = Path(sys.argv[2])
if target.exists():
    raise SystemExit("Refusing to overwrite an existing realm export.")
r = json.loads(Path("infra/keycloak/realm-export.json").read_text())
r.pop("users", None)
r["sslRequired"] = "all"
r["clients"][0]["redirectUris"] = ["https://" + u.netloc + "/api/v1/auth/sso/callback"]
target.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
with target.open("x") as f: json.dump(r, f, indent=2)
os.chmod(target, 0o644)
