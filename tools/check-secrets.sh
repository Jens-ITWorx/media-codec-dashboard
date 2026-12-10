#!/bin/sh
set -eu

# Keep this scanner dependency-free so it runs in both managed validation and
# the post-merge gate. It reports file names, never matching secret values.
if [ "$(git rev-parse --is-inside-work-tree 2>/dev/null)" != "true" ]; then
  echo "Secret scan could not read the Git worktree" >&2
  exit 1
fi

tracked_files="$(git ls-files)"
tracked_sensitive_paths="$({
  printf '%s\n' "$tracked_files" | grep -E '(^|/)\.env($|\.)|(^|/)secrets/' || true
} | grep -Ev '(^|/)\.env\.example$|(^|/)secrets/\.gitkeep$' || true)"

if [ -n "$tracked_sensitive_paths" ]; then
  echo "Tracked secret-bearing paths are not allowed:" >&2
  printf '%s\n' "$tracked_sensitive_paths" >&2
  exit 1
fi

set +e
secret_files="$(git grep -IlE -- \
  '-----BEGIN ([A-Z0-9 ]+ )?PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,255}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}' \
  -- ':!package-lock.json' ':!tools/check-secrets.sh')"
grep_status=$?
set -e
if [ "$grep_status" -gt 1 ]; then
  echo "Secret scan could not inspect tracked files" >&2
  exit 1
fi

if [ -n "$secret_files" ]; then
  echo "Possible committed credential material found in:" >&2
  printf '%s\n' "$secret_files" >&2
  exit 1
fi

echo "Secret scan passed"
