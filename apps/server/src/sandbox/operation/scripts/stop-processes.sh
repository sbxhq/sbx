#!/usr/bin/env bash
# Stops every process process-compose runs and process-compose itself; process-compose ends each
# process's group with TERM, then KILL after its shutdown timeout, and returns once all are gone. A
# health check still waiting for them (check-health.sh) ends too.
set -euo pipefail

directory="$HOME/.sbx"
socket="$directory/process-compose.sock"
export PC_LOG_FILE="$directory/process-compose.log" NO_COLOR=1 PC_API_TOKEN_PATH="$directory/guard-token"
mkdir -p "$directory" "${XDG_CONFIG_HOME:-$HOME/.config}/process-compose"
compose() { process-compose --use-uds --unix-socket "$socket" "$@"; }

pkill -TERM -f "^(\S*/)?process-compose .*--unix-socket $socket project is-ready" || true
if ! compose project state > /dev/null 2>&1; then
  # Not running (never started, or a pause didn't keep them), or running with another token, which
  # refuses this one: TERM stops it and its processes all the same.
  running="^(\S*/)?process-compose up .*--unix-socket $socket"
  pkill -TERM -f "$running" || true
  for _ in $(seq 120); do
    pgrep -f "$running" > /dev/null || break
    sleep 0.5
  done
  if pgrep -f "$running" > /dev/null; then
    echo "process-compose didn't stop:"
    pgrep -af "$running"
    exit 1
  fi
  rm -f "$socket"
  exit 0
fi
compose down
