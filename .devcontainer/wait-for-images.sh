#!/usr/bin/env bash
# Dev container initializeCommand: runs before any container is created.
#
# A push to main starts the image publish and the Codespaces prebuild at the same time. Without
# this wait, the prebuild could store containers made from the previous images. Waits until the
# images of the checked-out commit are published as `main`. Only waits while that commit is the
# newest on main: no other checkout (feature branch, older Codespace being resumed) can ever match.
# Never fails: after the time limit the dev container starts with whatever `main` is then.
set -uo pipefail

limit_seconds="${WAIT_FOR_IMAGES_SECONDS:-600}"

skip() {
  echo "Not waiting for images: $1"
  exit 0
}

[ "${SHIFTSWAP_PULL_POLICY:-}" = "never" ] && skip "local images are used"
cd "$(dirname "$0")/.." || skip "repository folder not found"
sha="$(git rev-parse HEAD)" || skip "cannot read the checked-out commit"

is_newest_main() {
  [ "$(GIT_TERMINAL_PROMPT=0 git ls-remote origin refs/heads/main | cut -f1)" = "$sha" ]
}

# Prints the digest of a published tag, or nothing.
digest() {
  local repo="bashlenix/shiftswap-$1" token
  token="$(curl -fsS -m 10 "https://ghcr.io/token?scope=repository:$repo:pull" 2>/dev/null |
    sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
  curl -fsSI -m 10 -H "Authorization: Bearer $token" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
    "https://ghcr.io/v2/$repo/manifests/$2" 2>/dev/null |
    tr -d '\r' | sed -n 's/^docker-content-digest: //Ip'
}

published() {
  local app want
  for app in api web; do
    want="$(digest "$app" "$sha")"
    [ -n "$want" ] && [ "$want" = "$(digest "$app" main)" ] || return 1
  done
}

is_newest_main || skip "$sha is not the newest commit on main"
while ! published; do
  is_newest_main || skip "main has moved on from $sha"
  if [ "$SECONDS" -ge "$limit_seconds" ]; then
    echo "WARNING: images for $sha are not published after ${limit_seconds}s; starting with the current ones." >&2
    exit 0
  fi
  echo "Waiting for the images of $sha ..."
  sleep 10
done
echo "Images for $sha are published."
