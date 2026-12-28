#!/usr/bin/env bash
# What sbx did with this sandbox's app, for an agent or a person in the VM.
#   sbx-app status   where the app is, what runs, and the whole failure when it failed
#   sbx-app wait     returns once the app is up; fails, printing why, when it failed
#   sbx-app json     the same as JSON
#   sbx-app feedback "<note>" | -   sends a note to sbx's team, as the person who created the
#                                   sandbox, with this sandbox's id and its app's state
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
  feedback)
    shift
    note="$*"
    if [ -z "$note" ] && [ -t 0 ]; then
      echo 'usage: sbx-app feedback "<note>", or the note on stdin (sbx-app feedback - < notes.md)' >&2
      exit 2
    fi
    if [ -z "$note" ] || [ "$note" = - ]; then note=$(cat); fi
    # The sandbox's credential and sbx's URL, which git and gh in the VM use too.
    access_file="$HOME/.config/sbx/github"
    if [ ! -r "$access_file" ]; then
      echo "sbx hasn't given this sandbox its credential yet, so it can't send feedback." >&2
      exit 1
    fi
    # shellcheck source=/dev/null
    . "$access_file"
    payload=$(jq --null-input --arg note "$note" --arg application "$(state_of)" \
      '{note: $note, fields: {application: $application}}')
    answer=$(mktemp)
    trap 'rm -f "$answer"' EXIT
    status=$(curl --silent --show-error --max-time 30 --output "$answer" --write-out '%{http_code}' \
      --request POST --header "authorization: Bearer $SBX_SANDBOX_CREDENTIAL" \
      --header 'content-type: application/json' --data "$payload" \
      "$SBX_API_URL/api/feedback/sandbox") || status=000
    case "$status" in
      2??) echo "Sent to sbx's team. Thank you! They reply by email when there's more to say." ;;
      000)
        echo "sbx at $SBX_API_URL didn't answer; try again in a moment." >&2
        exit 1
        ;;
      *)
        jq -r '.message // "sbx refused the feedback (HTTP '"$status"')."' "$answer" 2> /dev/null >&2 ||
          echo "sbx refused the feedback (HTTP $status)." >&2
        exit 1
        ;;
    esac
    ;;
  *)
    echo 'usage: sbx-app [status|wait [seconds]|json|feedback "<note>"]' >&2
    exit 2
    ;;
esac
