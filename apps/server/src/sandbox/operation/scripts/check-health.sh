#!/usr/bin/env bash
# Waits up to SBX_HEALTH_TIMEOUT_SECONDS for every process to be ready, the health probe process
# included (it is ready once SBX_HEALTH_CHECK passes: every port answers), and says what isn't when
# it gives up.
set -uo pipefail
: "${SBX_HEALTH_TIMEOUT_SECONDS:?}" "${SBX_HEALTH_CHECK:?}" "${SBX_PROBE_PROCESS:?}"

directory="$HOME/.sbx"
socket="$directory/process-compose.sock"
export PC_LOG_FILE="$directory/process-compose.log" NO_COLOR=1 PC_API_TOKEN_PATH="$directory/guard-token"
mkdir -p "$directory" "${XDG_CONFIG_HOME:-$HOME/.config}/process-compose"
compose() { process-compose --use-uds --unix-socket "$socket" "$@"; }

if timeout "$SBX_HEALTH_TIMEOUT_SECONDS" process-compose --use-uds --unix-socket "$socket" \
  project is-ready --wait > /dev/null 2>&1; then
  exit 0
fi
echo "The app wasn't healthy within ${SBX_HEALTH_TIMEOUT_SECONDS}s:"
compose process list --output json | jq -r --arg probe "$SBX_PROBE_PROCESS" '.[]
  | select(.name != $probe and .status != "Running") | "\(.name) ended with exit code \(.exit_code)"'
# Once more, to say which ports didn't answer.
bash -c "$SBX_HEALTH_CHECK" || true
exit 1
