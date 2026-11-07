# CLAUDE.md

## Code review by risk

Every commit that touches code is reviewed first. A hook (`.claude/hooks/require-code-review.sh`) blocks `git commit` until the exact staged diff is stamped: run `/mattpocock-skills:code-review`, act on the findings, then `.claude/hooks/require-code-review.sh --stamp`. Re-stamp after any further edit. Commits touching only `*.md`, `.gitignore` or `LICENSE` pass without a stamp. Deliberate bypass: `CLAUDE_SKIP_REVIEW=1 git commit …`.

Before opening a PR, run `/code-review` at the level of the change's risk tier. The tier answers one question: can this code cause damage on its own before a human notices?

- **C** – yes: shift assignment and trades/swaps, anything that changes who works when, auth and permissions, Prisma schema and migrations, data deletion, notifications users receive. `/code-review xhigh`.
- **B** – errors stay internal or a human approves in between (admin-only views, internal tooling, refactors behind tests). `/code-review high`.
- **A** – nothing changes for users: docs, tests, CI config, dev scripts, copy tweaks. `/code-review low`.

When in doubt, C. Code behind a flag that is off is tiered by what it does when switched on. The PR description starts with `Risk: <A|B|C> – <reason>`.
