# syntax=docker/dockerfile:1.7
# Official source installs: minio/minio and minio/mc, AGPL-3.0.
FROM golang:1.25-alpine AS builder
ENV CGO_ENABLED=0 GOBIN=/out
RUN apk add --no-cache git ca-certificates && mkdir -p /out
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build go install -p 2 github.com/minio/minio@RELEASE.2025-10-15T17-29-55Z
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build go install -p 2 github.com/minio/mc@RELEASE.2025-08-13T08-35-41Z
FROM alpine:3.22 AS runtime
RUN apk add --no-cache ca-certificates && addgroup -g 10001 objectstore && adduser -D -u 10001 -G objectstore objectstore && mkdir -p /data && chown objectstore:objectstore /data
COPY --from=builder /out/minio /out/mc /usr/local/bin/
USER objectstore
ENTRYPOINT ["/usr/local/bin/minio"]
