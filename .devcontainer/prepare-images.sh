#!/usr/bin/env bash
# Dev container initializeCommand: runs on the host before any container is created or started.
#
# A push to main starts the image publish and the Codespaces prebuild at the same time. Without a
# wait, the prebuild would store containers made from the previous images. So while a publish of
# the checked-out commit is running, wait for it; then fetch the newest images. Never fails: if
# something goes wrong, the dev container starts with the images it can get.
set -uo pipefail

limit_seconds="${PREPARE_IMAGES_SECONDS:-600}" # for a running publish
grace_seconds="${PREPARE_IMAGES_GRACE:-60}"    # for GitHub errors or a publish not listed yet
runs_url="https://api.github.com/repos/Bashlenix/ShiftSwap/actions/workflows/publish-images.yml/runs"

finish() {
  echo "prepare-images: $1"
  exit 0
}

[ "${SHIFTSWAP_PULL_POLICY:-}" = "never" ] && finish "local images are used"
# Resumed Codespace, or one created from a prebuild: its containers are kept as they are.
# "Rebuild Container" removes the workspace container, so it does fetch the newest images.
docker container inspect shiftswap-workspace-1 >/dev/null 2>&1 && finish "containers already exist"
cd "$(dirname "$0")/.." || finish "repository folder not found"
sha="$(git rev-parse HEAD)" || finish "cannot read the checked-out commit"

# Prints running, done, none (no publish of this commit) or error.
publish_state() {
  local reply
  reply="$(curl -fsS -m 10 "$runs_url?head_sha=$sha&per_page=1" 2>/dev/null)" || {
    echo error
    return
  }
  case "$(tr -d ' \n' <<<"$reply")" in
    *'"total_count":0'*) echo none ;;
    *'"status":"completed"'*) echo done ;;
    *'"status":"'*) echo running ;;
    *) echo error ;;
  esac
}

commit_age() { echo $(($(date +%s) - $(git show -s --format=%ct HEAD))); }

seen_running=false
while [ "$SECONDS" -lt "$limit_seconds" ]; do
  state="$(publish_state)"
  case "$state" in
    done) break ;;
    running) seen_running=true ;;
    # A brand-new commit may not be listed yet. Older ones (feature branches) never will be.
    none) [ "$(commit_age)" -lt "$grace_seconds" ] || break ;;
    # One failed request must not end the wait for a publish that is known to be running.
    error) $seen_running || [ "$SECONDS" -lt "$grace_seconds" ] || break ;;
  esac
  echo "prepare-images: publish of $sha: $state, waiting"
  sleep 15
done

pids=()
for app in api web; do
  docker pull -q --platform linux/amd64 "ghcr.io/bashlenix/shiftswap-$app:main" &
  pids+=($!)
done
for pid in "${pids[@]}"; do
  wait "$pid" || echo "prepare-images: WARNING: an image could not be downloaded" >&2
done
finish "done"
