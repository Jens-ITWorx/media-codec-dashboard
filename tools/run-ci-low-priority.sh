#!/usr/bin/env sh
set -eu

# Repository-local CI must not make the production control plane unresponsive
# when both workloads share the same Unraid host. Child processes inherit the
# lower CPU and, where supported, best-effort I/O priority.
nice_level="${CI_NICE_LEVEL:-10}"

if command -v ionice >/dev/null 2>&1; then
  exec nice -n "$nice_level" ionice -c 2 -n 7 "$@"
fi

exec nice -n "$nice_level" "$@"
