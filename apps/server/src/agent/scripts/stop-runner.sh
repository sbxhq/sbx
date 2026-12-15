#!/usr/bin/env bash
# Stops the vendor's runner sbx started for an agent session, and everything it started: the process
# group in ~/.sbx/runner.pid gets TERM, then KILL after 10 seconds. The file names the boot it was
# written in: after a reboot its group is gone, and the id may be another's.
set -euo pipefail

pid_file="$HOME/.sbx/runner.pid"
[ -f "$pid_file" ] || exit 0
read -r group boot < "$pid_file" || true
rm -f "$pid_file"
[ "$boot" = "$(cat /proc/sys/kernel/random/boot_id)" ] || exit 0
[[ "$group" =~ ^[0-9]+$ ]] && [ "$group" -gt 1 ] || exit 0

kill -TERM -- "-$group" 2> /dev/null || exit 0
for _ in $(seq 20); do
  kill -0 -- "-$group" 2> /dev/null || exit 0
  sleep 0.5
done
kill -KILL -- "-$group" 2> /dev/null || true
