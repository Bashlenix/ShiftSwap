#!/usr/bin/env bash
# Runs the app from this checkout, inside a running Codespace. Use it on a feature branch or a
# tag (Codespaces start with the published version of main). Resets the demo data.
#
# The web container must not be recreated: the workspace container shares its network, so the
# forwarded port would die with it. Its built files are replaced in place instead (`vite preview`
# reads them from disk). Changes to vite.config.ts itself therefore do not apply.
set -euo pipefail
cd "$(dirname "$0")/.."

compose() {
  docker compose \
    -f docker-compose.yml \
    -f .devcontainer/docker-compose.devcontainer.yml \
    -f .devcontainer/docker-compose.build.yml \
    "$@"
}

if [ -z "$(compose ps -q web)" ]; then
  echo "The app is not running here. Open the repository in a Codespace first." >&2
  exit 1
fi

compose build api web

# This checkout may be older than main, whose migrations already ran: start with an empty database.
compose stop api
compose exec -T db psql -q -U shiftswap -d postgres \
  -c 'DROP DATABASE IF EXISTS shiftswap WITH (FORCE)' -c 'CREATE DATABASE shiftswap'
compose up -d --no-deps --build --wait api

docker run --rm "ghcr.io/bashlenix/shiftswap-web:${SHIFTSWAP_IMAGE_TAG:-main}" tar -c dist |
  compose exec -T web tar -x
echo "The app now runs the code of this checkout. Reload the browser tab."
