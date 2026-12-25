#!/bin/sh
# Idempotent private credentials. Do not copy the full environment into Prometheus.
set -eu
umask 077
cfg=$1; state=$2; mkdir -p "$state"
for k in METRICS_BEARER_TOKEN GRAFANA_ADMIN_PASSWORD; do
 if ! grep -q "^$k=" "$cfg"; then printf '%s=%s\n' "$k" "$(openssl rand -hex 32)" >> "$cfg"; fi
done
# Secret files have no newline; the Grafana/Prometheus containers use the install UID.
for pair in METRICS_BEARER_TOKEN:metrics-token GRAFANA_ADMIN_PASSWORD:grafana-password; do
 key=${pair%:*}; file=$state/${pair#*:}; value=$(sed -n "s/^$key=//p" "$cfg")
 [ "${#value}" -ge 32 ] || { echo "Missing or too short credential: $key" >&2; exit 1; }
 tmp=$(mktemp "$state/secret.XXXXXX"); printf %s "$value" > "$tmp"; chmod 400 "$tmp"; mv "$tmp" "$file"
done
mkdir -p "$state/prometheus" "$state/grafana"
if [ "$(id -u)" = 0 ]; then chown 1000:1000 "$state/metrics-token" "$state/grafana-password" "$state/prometheus" "$state/grafana"; fi
