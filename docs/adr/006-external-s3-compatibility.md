# ADR 006: Provider-independent object storage

The gateway and worker share a validated configuration, but signing uses a separate client for the exact public origin. Do not rewrite Host or signed paths. Configure distinct raw/processed buckets, provider region, endpoint and addressing style. Virtual-hosted HTTPS requires matching bucket DNS and certificates; avoid dotted names with a single-label wildcard certificate.

Both services HEAD both buckets at startup and for readiness. Only a 404 (never a 403) enables opt-in creation. Some providers intentionally mask a missing bucket with 403; operators should verify IAM and existence out of band. External buckets default to read/verify-only provisioning. The app still needs explicitly scoped object, list and stat permissions. For temporary private CA trust mount the CA using NODE_EXTRA_CA_CERTS; normal TLS verification remains on. Only explicit staging can opt out for the S3 client's own agent, not for OIDC or other fetches.

MinIO is the reproducible compatibility target. Region and virtual-host signatures are tested offline; no commercial-provider compatibility or throughput is claimed without a real authorized tenant.

For an external provider bootstrap a fresh local installation normally, set S3_INTERNAL_ENDPOINT, S3_PUBLIC_ENDPOINT, S3_REGION, S3_BUCKET_RAW, S3_BUCKET_PROCESSED, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and S3_FORCE_PATH_STYLE in a private env file, then run `docker compose -f docker-compose.yml -f compose.external-s3.yml up --build --wait`. The overlay disables bundled MinIO. It does not migrate objects; to switch a live installation use a separately verified migration and ensure all historical objects are copied first. External S3 must be operated with the provider's own backup and access controls.
