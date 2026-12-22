#!/bin/sh
set -eu
umask 077
dir=${1:-.local/keys}; mkdir -p "$dir"
tmp=$(mktemp -d "$dir/.new.XXXXXX"); trap 'rm -rf "$tmp"' EXIT
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$tmp/private.pem" 2>/dev/null
openssl pkey -in "$tmp/private.pem" -pubout -out "$tmp/public.pem"
kid=$(openssl dgst -sha256 -r "$tmp/public.pem"|cut -c1-32)
mv "$tmp/private.pem" "$dir/$kid.key"; mv "$tmp/public.pem" "$dir/$kid.pub"; printf '%s\n' "$kid" > "$tmp/current"; mv "$tmp/current" "$dir/current"
