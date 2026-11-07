#!/usr/bin/env bash
# PreToolUse/Bash gate: refuse `git commit` while code changes have not been
# reviewed by /mattpocock-skills:code-review.
#
# The review is proved by a sentinel file holding the sha1 of the exact diff
# that was reviewed, so a review of an older diff does not let a newer one
# through. Write it with:  .claude/hooks/require-code-review.sh --stamp
#
# Bypass once:  CLAUDE_SKIP_REVIEW=1 git commit -m "..."
#
# Ported from digitale-mitarbeiter. Changes: works in git worktrees, sha1sum
# fallback, fails open without jq, stricter command parsing.
set -uo pipefail

root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
# --git-path, not "$root/.git/...": in a worktree .git is a file, not a dir.
sentinel=$(git -C "$root" rev-parse --path-format=absolute --git-path claude-review-ok)

# Codespaces images may lack shasum or jq: fall back to sha1sum, and fail open
# (allow the command) without jq rather than blocking every shell command.
if command -v shasum >/dev/null 2>&1; then sha() { shasum | cut -d' ' -f1; }
else sha() { sha1sum | cut -d' ' -f1; }; fi

# Paths that are not code, and so never need a review.
not_code='(\.md$|^\.gitignore$|^LICENSE$)'

if [ "${1:-}" = "--stamp" ]; then
  # Both diff shapes a commit can carry: staged only, and staged + unstaged
  # tracked (`git commit -a`).
  { git -C "$root" diff --cached | sha; git -C "$root" diff HEAD | sha; } > "$sentinel" \
    || { echo "could not write $sentinel" >&2; exit 1; }
  echo "stamped $sentinel"
  exit 0
fi

command -v jq >/dev/null 2>&1 || exit 0
cmd=$(jq -r '.tool_input.command // ""')
# Drop quoted strings so text inside a commit message is never read as a flag,
# a bypass, or a command.
bare=$(printf '%s' "$cmd" | sed -E "s/\"([^\"\\\\]|\\\\.)*\"/\"\"/g; s/'[^']*'/''/g")

# A command start (line start, ; & | or "("), optionally after env assignments.
start='(^|[;&|(])[[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*'
# git global options, including ones taking a value: -C dir, -c key=value.
git_opts='([[:space:]]+(-[Cc][[:space:]]+[^[:space:]]+|-[^[:space:]]+))*'
printf '%s' "$bare" | grep -qE "${start}git${git_opts}[[:space:]]+commit([[:space:]]|$|[;&|)])" || exit 0
printf '%s' "$bare" | grep -qE "${start}CLAUDE_SKIP_REVIEW=1[[:space:]]" && exit 0

# `-a` / `--all` (also combined short flags like -am) commit tracked unstaged
# changes too, so compare against `diff HEAD` instead of the index.
if printf '%s' "$bare" | grep -qE '[[:space:]](-[a-zA-Z]*a[a-zA-Z]*|--all)([[:space:]]|$)'; then
  diff_args=(HEAD)
else
  diff_args=(--cached)
fi
changed=$(git -C "$root" diff "${diff_args[@]}" --name-only)
want=$(git -C "$root" diff "${diff_args[@]}" | sha)

# Docs-only (or empty) commits pass straight through.
code=$(printf '%s\n' "$changed" | grep -v '^$' | grep -vE "$not_code" || true)
[ -z "$code" ] && exit 0

grep -qFx "$want" "$sentinel" 2>/dev/null && exit 0

jq -n --arg files "$code" '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: (
      "This commit touches code and has not been reviewed yet:\n" + $files +
      "\n\nRun /mattpocock-skills:code-review on these changes, act on the findings, then stamp the review with:\n" +
      "  .claude/hooks/require-code-review.sh --stamp\n" +
      "and commit again. The stamp is tied to this exact diff, so re-stamp after any further edit.\n" +
      "To skip deliberately: CLAUDE_SKIP_REVIEW=1 git commit ..."
    )
  }
}'
