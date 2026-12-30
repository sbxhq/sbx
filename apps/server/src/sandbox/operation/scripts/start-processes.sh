#!/usr/bin/env bash
# Runs the recipe's processes under process-compose with the config in SBX_PROCESS_COMPOSE_CONFIG,
# then fails, saying why and with their last lines, when one ended within SBX_START_GRACE_SECONDS.
# Once they started, ~/.sbx/started holds SBX_START_FINGERPRINT, for read-processes-current.sh.
set -euo pipefail
: "${SBX_PROCESS_COMPOSE_CONFIG:?}" "${SBX_START_GRACE_SECONDS:?}" "${SBX_PROBE_PROCESS:?}" "${SBX_GUARD_TOKEN:?}" "${SBX_START_FINGERPRINT:?}"

directory="$HOME/.sbx"
config="$directory/process-compose.json"
socket="$directory/process-compose.sock"
export PC_LOG_FILE="$directory/process-compose.log" NO_COLOR=1
# Without its config home, every call prints a warning about it into the output.
mkdir -p "$directory" "${XDG_CONFIG_HOME:-$HOME/.config}/process-compose"
rm -f "$directory/started"
# process-compose asks every request for the token in this file, its own CLI's included.
# Written whole and moved into place, since StartSsh writes it too and process-compose reads it once.
(umask 077 && printf '%s' "$SBX_GUARD_TOKEN" > "$directory/guard-token.$$" &&
  mv "$directory/guard-token.$$" "$directory/guard-token")
guard_fingerprint="$(printf '%s' "$SBX_GUARD_TOKEN" | sha256sum | cut -d ' ' -f 1)"
# The processes inherit this environment: an app that shows its env must not show the token.
unset SBX_GUARD_TOKEN
export PC_API_TOKEN_PATH="$directory/guard-token"
compose() { process-compose --use-uds --unix-socket "$socket" "$@"; }

printf '%s' "$SBX_PROCESS_COMPOSE_CONFIG" > "$config"
# process-compose reads its token once, as it starts, and refuses every request with another one,
# which would read as not running and start a second: one that refuses this token and was started
# with another is stopped (TERM stops its processes first) and started again below. One that
# accepts it is kept, also when it started before this hash was kept.
compose_guard="$directory/process-compose-guard"
running="^(\S*/)?process-compose up .*--unix-socket $socket"
if pgrep -f "$running" > /dev/null && ! compose project state > /dev/null 2>&1 &&
  [ "$(cat "$compose_guard" 2>/dev/null)" != "$guard_fingerprint" ]; then
  pkill -TERM -f "$running" || true
  for _ in $(seq 120); do
    pgrep -f "$running" > /dev/null || break
    sleep 0.5
  done
  if pgrep -f "$running" > /dev/null; then
    echo "process-compose, started with another token, didn't stop:"
    pgrep -af "$running"
    exit 1
  fi
fi
if compose project state > /dev/null 2>&1; then
  printf '%s' "$guard_fingerprint" > "$compose_guard"
  # Still running (a resume whose pause kept the processes): brought in line with the recipe.
  compose project update --config "$config"
else
  rm -f "$socket"
  # process-compose runs without a token, unguarded, when its file is empty.
  [ -s "$PC_API_TOKEN_PATH" ]
  printf '%s' "$guard_fingerprint" > "$compose_guard"
  # Its banner says how to attach, which is no use to whoever reads why the processes failed.
  process-compose up --detached --use-uds --unix-socket "$socket" --config "$config" --tui=false \
    > /dev/null
fi

sleep "$SBX_START_GRACE_SECONDS"
# A process that exited, or was restarted after it did, counts as ended.
ended=$(compose process list --output json | jq -r --arg probe "$SBX_PROBE_PROCESS" \
  '.[] | select(.name != $probe and (.status != "Running" or .restarts > 0)) | "\(.name) \(.exit_code)"')
if [ -z "$ended" ]; then
  printf '%s' "$SBX_START_FINGERPRINT" > "$directory/started"
  exit 0
fi
while read -r name exit_code; do
  echo "$name ended with exit code $exit_code:"
  # A process restarted after a crash repeats its output; once, without the blank lines, says it.
  compose process logs "$name" --tail 20 | grep -v '^[[:space:]]*$' | uniq || true
done <<< "$ended"
exit 1
