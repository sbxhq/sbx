#!/usr/bin/env bash
# `sbx logs` in the VM: a process's lines from process-compose, or the processes when none is
# named; before they start, setup's. Arguments: sbx's probe process, which stays hidden, whether to
# follow (true or false), then the process and the logs' flags.
set -euo pipefail
probe=$1
follow=$2
shift 2
socket="$HOME/.sbx/process-compose.sock"
export PC_LOG_FILE="$HOME/.sbx/process-compose.log" NO_COLOR=1 PC_API_TOKEN_PATH="$HOME/.sbx/guard-token"
# Without its config home, every call prints a warning about it.
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/process-compose"
compose() { process-compose --use-uds --unix-socket "$socket" "$@"; }

setup_log="$HOME/.sbx/setup.log"
setup=""
boot=""
if [ -f "$HOME/.sbx/setup.pid" ]; then read -r setup boot < "$HOME/.sbx/setup.pid" || true; fi

# setup.pid outlives a VM that lost power, and names the boot it is from.
if [ ! -S "$socket" ] && [ -f "$setup_log" ] && [ -n "$setup" ] && [ -d "/proc/$setup" ] &&
  [ "$boot" = "$(cat /proc/sys/kernel/random/boot_id)" ]; then
  echo "Setup is running; the processes start after it. Its output:" >&2
  if [ "$follow" != true ]; then
    tail -n 100 "$setup_log"
    exit 0
  fi
  tail -n +1 -f --sleep-interval 0.2 --pid "$setup" "$setup_log"
  # A setup that failed starts none.
  for _ in $(seq 15); do
    if [ -S "$socket" ]; then break; fi
    sleep 1
  done
  if [ ! -S "$socket" ]; then
    echo "Setup ended, and no process started." >&2
    exit 1
  fi
fi
if [ ! -S "$socket" ] && [ -s "$setup_log" ]; then
  echo "No process runs. Setup's output:" >&2
  tail -n 100 "$setup_log"
  exit 1
fi
if [ ! -S "$socket" ]; then
  echo "The sandbox runs no processes: its recipe names none, or they never started." >&2
  exit 1
fi
if [ $# -eq 0 ]; then
  compose process list --output wide | awk -v probe="$probe" '$2 != probe'
  exit 0
fi
name=$1
shift
names=$(compose process list --output json | jq -r --arg probe "$probe" '.[] | select(.name != $probe) | .name')
if ! grep -qxF -- "$name" <<< "$names"; then
  echo "The recipe has no process named $name; it has $(paste -sd ' ' <<< "$names")." >&2
  exit 1
fi
compose process logs "$name" "$@"
