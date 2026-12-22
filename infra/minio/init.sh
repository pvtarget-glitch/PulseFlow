#!/bin/sh
set -eu
until mc alias set local http://minio:9000 pulseflow-root "$MINIO_ROOT_PASSWORD" >/dev/null; do sleep 2; done
mc mb --ignore-existing local/pulseflow-raw local/pulseflow-processed
mc admin user add local pulseflow-app "$S3_APP_SECRET" >/dev/null
mc admin policy create local pulseflow-objects /policy.json >/dev/null
mc admin policy attach local pulseflow-objects --user pulseflow-app >/dev/null
