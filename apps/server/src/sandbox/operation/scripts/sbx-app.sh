#!/usr/bin/env bash
# What sbx did with this sandbox's app, for an agent or a person in the VM.
#   sbx-app status   where the app is, what runs, and the whole failure when it failed
#   sbx-app wait     returns once the app is up; fails, printing why, when it failed
#   sbx-app json     the same as JSON
set -euo pipefail
directory=/var/lib/sbx/application

state_of() { cat "$directory/state" 2> /dev/null || echo unknown; }

case "${1:-status}" in
  status) cat "$directory/status" 2> /dev/null || echo "sbx hasn't started this sandbox's app yet." ;;
  json) cat "$directory/application.json" 2> /dev/null || echo '{}' ;;
  wait)
    timeout="${2:-1800}"
    deadline=$((SECONDS + timeout))
    while :; do
      case "$(state_of)" in
        healthy | unverified)
          cat "$directory/status"
          exit 0
          ;;
        failed | unprepared | stopped)
          cat "$directory/status" >&2
          exit 1
          ;;
      esac
      if [ "$SECONDS" -ge "$deadline" ]; then
        echo "The app wasn't up after ${timeout}s; sbx-app status shows where it is." >&2
        exit 124
      fi
      sleep 2
    done
    ;;
  *)
    echo "usage: sbx-app [status|wait [seconds]|json]" >&2
    exit 2
    ;;
esac
