#!/usr/bin/env bash
# Runs the recipe's processes under process-compose with the config in SBX_PROCESS_COMPOSE_CONFIG,
# then fails, saying why and with their last lines, when one ended within SBX_START_GRACE_SECONDS.
set -euo pipefail
: "${SBX_PROCESS_COMPOSE_CONFIG:?}" "${SBX_START_GRACE_SECONDS:?}" "${SBX_PROBE_PROCESS:?}"

directory="$HOME/.sbx"
config="$directory/process-compose.json"
socket="$directory/process-compose.sock"
export PC_LOG_FILE="$directory/process-compose.log" NO_COLOR=1
# Without its config home, every call prints a warning about it into the output.
mkdir -p "$directory" "${XDG_CONFIG_HOME:-$HOME/.config}/process-compose"
compose() { process-compose --use-uds --unix-socket "$socket" "$@"; }

printf '%s' "$SBX_PROCESS_COMPOSE_CONFIG" > "$config"
if compose project state > /dev/null 2>&1; then
  # Still running (a resume whose pause kept the processes): brought in line with the recipe.
  compose project update --config "$config"
else
  rm -f "$socket"
  # Its banner says how to attach, which is no use to whoever reads why the processes failed.
  process-compose up --detached --use-uds --unix-socket "$socket" --config "$config" --tui=false \
    > /dev/null
fi

sleep "$SBX_START_GRACE_SECONDS"
# A process that exited, or was restarted after it did, counts as ended.
ended=$(compose process list --output json | jq -r --arg probe "$SBX_PROBE_PROCESS" \
  '.[] | select(.name != $probe and (.status != "Running" or .restarts > 0)) | "\(.name) \(.exit_code)"')
[ -z "$ended" ] && exit 0
while read -r name exit_code; do
  echo "$name ended with exit code $exit_code:"
  # A process restarted after a crash repeats its output; once, without the blank lines, says it.
  compose process logs "$name" --tail 20 | grep -v '^[[:space:]]*$' | uniq || true
done <<< "$ended"
exit 1
