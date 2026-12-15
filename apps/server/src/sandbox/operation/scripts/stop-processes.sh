#!/usr/bin/env bash
# Stops every process process-compose runs and process-compose itself; process-compose ends each
# process's group with TERM, then KILL after its shutdown timeout, and returns once all are gone.
set -euo pipefail

directory="$HOME/.sbx"
socket="$directory/process-compose.sock"
export PC_LOG_FILE="$directory/process-compose.log" NO_COLOR=1
mkdir -p "$directory" "${XDG_CONFIG_HOME:-$HOME/.config}/process-compose"
compose() { process-compose --use-uds --unix-socket "$socket" "$@"; }

if ! compose project state > /dev/null 2>&1; then
  # Not running (never started, or a pause didn't keep them).
  rm -f "$socket"
  exit 0
fi
compose down
