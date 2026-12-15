#!/usr/bin/env bash
# Runs the recipe's setup command SBX_SETUP_COMMAND, holding a lock so a run left behind (a provider
# that doesn't stop a command whose call timed out) and a new one never change the checkout
# together, and ending it at SBX_SETUP_TIMEOUT_SECONDS.
set -uo pipefail
: "${SBX_SETUP_COMMAND:?}" "${SBX_SETUP_TIMEOUT_SECONDS:?}"

mkdir -p "$HOME/.sbx"
flock --nonblock --conflict-exit-code 75 "$HOME/.sbx/setup.lock" \
  timeout --kill-after 10 "$SBX_SETUP_TIMEOUT_SECONDS" bash -c "$SBX_SETUP_COMMAND"
status=$?
if [ "$status" -eq 75 ]; then echo "An earlier setup run is still going in this sandbox; try again once it ends."; fi
if [ "$status" -eq 124 ]; then echo "Setup ran longer than ${SBX_SETUP_TIMEOUT_SECONDS}s."; fi
exit "$status"
