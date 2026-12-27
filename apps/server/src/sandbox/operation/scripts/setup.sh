#!/usr/bin/env bash
# Runs the recipe's setup command SBX_SETUP_COMMAND, holding a lock so a run left behind (a provider
# that doesn't stop a command whose call timed out) and a new one never change the checkout
# together, and ending it at SBX_SETUP_TIMEOUT_SECONDS. It runs in a session of its own, its group in
# ~/.sbx/setup.pid, so the next operation can stop it and everything it started (stop-setup.sh).
set -uo pipefail
: "${SBX_SETUP_COMMAND:?}" "${SBX_SETUP_TIMEOUT_SECONDS:?}"

directory="$HOME/.sbx"
pid_file="$directory/setup.pid"
mkdir -p "$directory"

# The session inherits the lock, so it holds it until setup ends, even if this script is stopped.
exec 9> "$directory/setup.lock"
if ! flock --nonblock 9; then
  echo "An earlier setup run is still going in this sandbox; try again once it ends."
  exit 75
fi

# shellcheck disable=SC2016 # Expanded by the session's own shell, which is its group's leader.
setsid --wait bash -c 'echo "$$ $(cat /proc/sys/kernel/random/boot_id)" > "$1"; exec timeout --kill-after 10 "$2" bash -c "$3"' \
  setup "$pid_file" "$SBX_SETUP_TIMEOUT_SECONDS" "$SBX_SETUP_COMMAND"
status=$?
rm -f "$pid_file"
if [ "$status" -eq 124 ]; then echo "Setup ran longer than ${SBX_SETUP_TIMEOUT_SECONDS}s."; fi
exit "$status"
