#!/usr/bin/env bash
# Exits 0 while process-compose still runs the processes: after a resume, only when the pause kept
# them.
export PC_LOG_FILE="$HOME/.sbx/process-compose.log" NO_COLOR=1 PC_API_TOKEN_PATH="$HOME/.sbx/guard-token"
mkdir -p "$HOME/.sbx" "${XDG_CONFIG_HOME:-$HOME/.config}/process-compose"
process-compose --use-uds --unix-socket "$HOME/.sbx/process-compose.sock" project state > /dev/null 2>&1
