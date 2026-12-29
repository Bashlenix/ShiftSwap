# Fast Codespace Start and Faster CI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The login page opens within 90 s of creating a Codespace from `main`, and CI takes roughly 6-8 minutes.

**Architecture:** A workflow on `main` publishes the API and web images to GHCR. The dev container downloads them instead of building. CI jobs run in parallel, reuse cached image layers, and start the dev container with images built from the PR itself.

**Tech Stack:** GitHub Actions, Docker Buildx, Docker Compose, Dev Containers, GitHub Codespaces prebuilds.

**Spec:** `docs/superpowers/specs/2026-12-29-fast-codespace-and-ci-design.md`

## Global Constraints

- Images: `ghcr.io/bashlenix/shiftswap-api` and `ghcr.io/bashlenix/shiftswap-web`, tagged `main` and the full commit SHA.
- `packages: write` only in `publish-images.yml`. PR workflows never publish.
- Job names `checks` and `zero-setup` must not change (required by the `main` ruleset).
- Coverage limits, audit, gitleaks, smoke and browser tests all stay.
- The base `docker-compose.yml` keeps building from source.
- Task 1 is merged and its images are public before Task 2 is merged.
- Risk tier B for both PRs (`/code-review high`). Commits and PRs in English, no AI attribution.

## Review Focus

1. Images missing or private: the Codespace cannot start. Pinned by the anonymous pull check in Task 1, step 5.
2. Prebuild finishes before the images are published: the professor must still get the newest version. Pinned by the wait script in Task 2, step 1 and checked in Task 3, step 3.
3. A PR silently testing `main`'s images instead of its own. Pinned by the image ID check in Task 2, step 3.
4. A developer on a feature branch sees `main`'s app and is confused. Pinned by the README text in Task 2, step 4.
5. Background `npm ci` fails: the app must still open. Pinned by CI starting the stack without it (Task 2, step 3).

---

### Task 1: Publish images (PR 1, branch `chore/bashi-29.12.2026-publish-demo-images`)

**Files:**
- Create: `.github/workflows/publish-images.yml`
- Add: the spec and this plan

**Interfaces:**
- Produces: the two public images above; build cache scopes `api` and `web` (type `gha`, `mode=max`), written on `main` so PRs can read them.

- [ ] **Step 1: Create the workflow**

Triggers: `push` to `main`, `workflow_dispatch`. Permissions: `contents: read`, `packages: write`. Concurrency group `publish-images-${{ github.ref }}`, `cancel-in-progress: false`. A `build` job with a matrix over `api` and `web` with `timeout-minutes: 15` and these steps:

`actions/checkout@v7`, `docker/setup-buildx-action@v4`, `docker/login-action@v4` (registry `ghcr.io`, `GITHUB_TOKEN`), then `docker/build-push-action@v7` with context `.`, file `apps/${{ matrix.app }}/Dockerfile`, `push: true`, tag `${{ github.sha }}`, `cache-from: type=gha,scope=${{ matrix.app }}` and `cache-to: type=gha,scope=${{ matrix.app }},mode=max`.

A `release` job (`needs: build`) then points both `main` tags at that SHA with `docker buildx imagetools create` (5 attempts, 10 s apart). It skips this when the SHA is no longer the tip of `main`, so re-running an old run cannot roll back. A failed build therefore never leaves the two images on different versions.

Guard the `build` job with `if: github.ref == 'refs/heads/main'`, so a manual run on another branch cannot overwrite the `main` tag.

- [ ] **Step 2: Lint the workflow**

Run: `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:latest`
Expected: no output, exit code 0.

- [ ] **Step 3: Review, commit, open the PR, merge when CI is green** (the owner merges)

Commit: `ci: publish api and web images from main`

- [ ] **Step 4: Owner makes both packages public**

GitHub profile > Packages > `shiftswap-api` > Package settings > Change visibility > Public. Repeat for `shiftswap-web`.

- [ ] **Step 5: Check that anyone can pull them**

Run with an empty Docker login: `DOCKER_CONFIG=$(mktemp -d) docker manifest inspect ghcr.io/bashlenix/shiftswap-api:main` and the same for `shiftswap-web`.
Expected: a manifest that includes `linux/amd64` for both. `denied` means the package is still private.

---

### Task 2: Dev container and CI use ready-made images (PR 2)

Branch: `chore/bashi-<date>-fast-codespace-start`, from `main` after Task 1 step 5 passes.

**Files:**
- Modify: `.devcontainer/devcontainer.json`, `.devcontainer/docker-compose.devcontainer.yml`, `.github/workflows/ci.yml`, `README.md`, `docs/sdd.md`

**Interfaces:**
- Consumes: Task 1's images and cache scopes.
- Produces: `SHIFTSWAP_IMAGE_TAG` (default `main`) and `SHIFTSWAP_PULL_POLICY` (default `missing`).

- [ ] **Step 1: Switch the dev container override to images**

Add to `api` (keeping its `environment`), and the same with `shiftswap-web` for `web`:

```yaml
build: !reset null
image: ghcr.io/bashlenix/shiftswap-api:${SHIFTSWAP_IMAGE_TAG:-main}
platform: linux/amd64
pull_policy: ${SHIFTSWAP_PULL_POLICY:-missing}
```

In `devcontainer.json`, rename `onCreateCommand` to `postCreateCommand` (value stays `npm ci`) and add `"initializeCommand": "bash .devcontainer/prepare-images.sh"`.

Create `.devcontainer/prepare-images.sh` (no arguments, always exits 0). It does nothing when `SHIFTSWAP_PULL_POLICY` is `never` or `shiftswap-workspace-1` exists. Otherwise it asks the GitHub API for the publish run of the checked-out commit, waits while it is running (at most 10 minutes; 60 s for API errors or a commit too new to be listed), then pulls both `main` images. A failed pull only prints a warning.

Create `.devcontainer/docker-compose.build.yml`, which gives `api` and `web` their `build` (context `.`, own Dockerfile) and `pull_policy: build` back, and `scripts/codespace-build.sh`, which uses all three Compose files to build both images, recreate the `shiftswap` database (an older checkout cannot use a newer schema) and restart `api`, and copies the newly built `dist` into the running `web` container. `web` must not be recreated, because the workspace shares its network.

- [ ] **Step 2: Check the merged Compose config**

Run: `docker compose -f docker-compose.yml -f .devcontainer/docker-compose.devcontainer.yml config`
Expected: `api` and `web` have the GHCR image, `platform: linux/amd64`, `pull_policy: missing` and no `build`.
Run it again with `SHIFTSWAP_IMAGE_TAG=ci SHIFTSWAP_PULL_POLICY=never`.
Expected: tag `ci` and `pull_policy: never`.
Add `-f .devcontainer/docker-compose.build.yml`. Expected: both services have `build` again, and `api` still has `ALLOW_CODESPACE_ORIGINS: 'true'`.
Run `prepare-images.sh` on a branch with its own commits. Expected: it returns within a few seconds and says why.

- [ ] **Step 3: Update `ci.yml`**

- Remove `needs: checks` from `stack-smoke` and `zero-setup`.
- In both jobs, add `docker/setup-buildx-action@v4` and one `docker/build-push-action@v7` step per app with `load: true`, `push: false` and `cache-from: type=gha,scope=<app>`. Do not write the cache from PRs.
- `stack-smoke` tags: `shiftswap-api` and `shiftswap-web` (the names Compose gives its own builds). Start with `docker compose up -d --wait`, without `--build`.
- `zero-setup` tags: `ghcr.io/bashlenix/shiftswap-api:ci` and `-web:ci`. Set `SHIFTSWAP_IMAGE_TAG: ci` and `SHIFTSWAP_PULL_POLICY: never` in the job's `env`. The nightly (`schedule`) run uses `main` and `missing` instead and skips the build, so it tests the published images like a real Codespace.
- Start the dev container with `up --workspace-folder . --skip-non-blocking-commands`, so CI proves the app starts without the background `npm ci`.
- After the start, add a step that fails unless `docker inspect -f '{{.Image}}' shiftswap-api-1` equals `docker image inspect -f '{{.Id}}' ghcr.io/bashlenix/shiftswap-api:ci`, and the same for `web`.

Run actionlint as in Task 1. Expected: exit code 0.

- [ ] **Step 4: Update the docs**

- README "Try it": the Codespace runs the published version of `main`. On a feature branch, run `scripts/codespace-build.sh` in the terminal.
- `docs/sdd.md` sections on the dev container, environments and CI: published images, background `npm ci`, parallel jobs. The live SDD is the source of truth, so make the same edits there.

- [ ] **Step 5: Confirm the README command in a Codespace on this branch**

Run `scripts/codespace-build.sh` in its terminal, then sign in through the forwarded `*.app.github.dev` address.
Expected: the app restarts with the branch's code and the sign-in works. If it does not work, remove the script from the README before merging.

- [ ] **Step 6: Review, commit, open the PR**

Commit: `chore: start codespaces from published images and run ci jobs in parallel`
Expected: `checks`, `stack-smoke` and `zero-setup` pass. Record the total time in the PR and compare it with 15m12s.

---

### Task 3: Prebuild and real-world check (owner, with a second GitHub account)

- [ ] **Step 1: Time a Codespace without a prebuild.** Open the README badge from the second account and note the time until the login page.
- [ ] **Step 2: Turn on the prebuild.** Repository Settings > Codespaces > Set up prebuild: branch `main`, trigger on every push, only the professor's region, keep 1 version. Wait for its workflow to finish.
- [ ] **Step 3: Check freshness.** After a later merge to `main`, confirm in the prebuild log that `prepare-images.sh` ran and waited. Then create a Codespace and compare the running containers, not only the downloaded tag: `docker inspect -f '{{.Image}}' shiftswap-api-1` must equal `docker image inspect -f '{{.Id}}' ghcr.io/bashlenix/shiftswap-api:<newest main SHA>` after pulling that tag. Same for `web`. If the script did not run in the prebuild, stop and rethink this part.
- [ ] **Step 4: Time it again and sign in** as `anna@shiftswap.test`. Expected: 90 s or less. If it is slower, record the slowest step before changing anything.
- [ ] **Step 5: Record both times** in the README ("Try it") and the SDD (NFR-12), in a docs-only PR.
