#!/usr/bin/env bash
# Runs the app from this checkout, inside a Codespace. Use it on a feature branch or a tag
# (Codespaces start with the published version of main).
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

compose build web
compose up -d --no-deps --build --wait api

built="$(docker create "ghcr.io/bashlenix/shiftswap-web:${SHIFTSWAP_IMAGE_TAG:-main}")"
trap 'docker rm "$built" >/dev/null' EXIT
docker cp "$built:/app/apps/web/dist" - | docker cp - "$(compose ps -q web):/app/apps/web"
echo "The app now runs the code of this checkout. Reload the browser tab."
