#!/usr/bin/env bash
# `sbx logs` in the VM: a process's lines from process-compose, or the processes when none is
# named. Arguments: sbx's probe process, which stays hidden, then the process and the logs' flags.
set -euo pipefail
probe=$1
shift
socket="$HOME/.sbx/process-compose.sock"
export PC_LOG_FILE="$HOME/.sbx/process-compose.log" NO_COLOR=1 PC_API_TOKEN_PATH="$HOME/.sbx/guard-token"
# Without its config home, every call prints a warning about it.
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/process-compose"
compose() { process-compose --use-uds --unix-socket "$socket" "$@"; }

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
