#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
node tests/perf/chaos-worker.mjs
