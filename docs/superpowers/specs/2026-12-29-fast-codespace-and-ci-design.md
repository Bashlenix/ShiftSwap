# Fast Codespace start and faster CI: design

Date: 2026-12-29. Status: approved (approach C).

## Why

The professor opens a Codespace and should only have to sign in with a demo email and password.
That already works, but the first start takes about 5 minutes because everything is built on the
spot. The SDD target (NFR-12) is 90 s or less.

## Today (measured on the CI run of 2026-11-30)

| Part                                     | Time   |
| ---------------------------------------- | ------ |
| Dev container start, no cache            | 4m43s  |
| of which `npm ci` in the workspace       | 51 s   |
| `checks` job                             | 5m29s  |
| `zero-setup` job, starts after `checks`  | 9m37s  |
| Whole CI run                             | 15m12s |

No Codespaces prebuild workflow exists in the repository, so the prebuild is most likely off.

## Goals

- Login page within 90 s of opening a Codespace from `main`, with the prebuild.
- Without a prebuild, download images instead of building them.
- CI in roughly 6-8 minutes (estimate) with the same checks.

## Non-goals

- Public hosting, changes to app features, demo accounts or the reset-on-start behaviour.

## Approaches

| Approach                  | Trade-off                                                          |
| ------------------------- | ------------------------------------------------------------------ |
| A. Prebuild only          | Fastest and one setting, but back to 5 min if missing or elsewhere |
| B. Published images only  | Works in every region, but the images must still be downloaded     |
| **C. Both (chosen)**      | Fast with a fallback, for slightly more CI config                  |

## Design

### 1. Published images

- New workflow `publish-images.yml`: on push to `main` and on demand, build the API and web images
  and push them to `ghcr.io/bashlenix/shiftswap-api` and `-web`, tagged `main` and the commit SHA.
- It uses the built-in `GITHUB_TOKEN` with `packages: write`, in this workflow only.
- The `main` tags move only after both images were built, with retries, and only if the commit is
  still the newest one on `main`. A failed build or an old re-run therefore cannot mix or roll back
  versions. If tagging itself keeps failing, the run is red and must be re-run.
- PR workflows never publish.

### 2. Dev container

- `.devcontainer/docker-compose.devcontainer.yml` replaces `build` with the published `image` for
  `api` and `web`. The base `docker-compose.yml` keeps building from source, so laptops are unaffected.
- Image tag and pull policy come from environment variables. Defaults: `main` and `missing`, so a
  stopped Codespace can resume without the registry. Only `linux/amd64` is published.
- A push starts the prebuild and the publish at the same time, and containers that already exist in
  the snapshot are not replaced later. So an `initializeCommand` script, `prepare-images.sh`, asks
  GitHub whether a publish of the checked-out commit is running, waits for it (up to 10 minutes) and
  then downloads the newest images. If containers already exist, it does nothing.
- No automatic `npm ci`. Only development needs it, and in a real Codespace it kept both CPU cores busy
  for 2m48s while the browser was opening. Developers run it once themselves.

Consequence: a Codespace opened on a feature branch shows the app from `main` until the developer
runs `scripts/codespace-build.sh`. It resets the demo database, rebuilds the API container and replaces the web app's files
in place. A plain `docker compose up --build` would drop the setting that allows sign-in through the
Codespaces address, and would replace the web container whose network the workspace uses. The README will say so.

### 3. CI

- `stack-smoke` and `zero-setup` no longer wait for `checks`; all jobs run in parallel.
- `checks` and `zero-setup` keep their names because the `main` ruleset requires them.
- `zero-setup` builds the PR's own images with a layer cache, gives them a local tag, and starts the
  dev container with that tag and pull policy `never`. A PR therefore tests its own code.
- Coverage limits, audit, gitleaks, smoke and browser tests all stay.

### 4. Manual GitHub settings (repository owner)

- After the first publish: make both packages public.
- Settings > Codespaces > Set up prebuild: branch `main`, on push, the professor's region only, keep
  one version. Prebuild storage counts against the owner's quota.

## Order of work

1. Fix the date-dependent test (separate PR), so CI is green.
2. Merge the publish workflow and make the packages public.
3. Merge the dev container and CI changes. This must come after step 2: a dev container pointing at
   missing or private images cannot start.
4. Turn on the prebuild.

## Verification

- `zero-setup` passes on the PR using the PR's own images.
- Time a real Codespace with a second GitHub account, with the prebuild and without it.
- Confirm that a Codespace created from an older prebuild pulls the newest images.
- Sign in with a demo account and record the times in the SDD.

## Risks

- GHCR unreachable: the start fails. Recovery is rebuilding the container later; goes in the README. An
  existing Codespace still resumes.
- Bad merge to `main`: re-run the publish workflow on a revert. SHA tags keep older versions.
