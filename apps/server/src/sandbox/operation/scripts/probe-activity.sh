#!/usr/bin/env bash
# Says whether something works in the VM, for the job that pauses a sandbox past its TTL. Prints one
# line of JSON: the CPU seconds used since the last probe by every process that isn't sbx's or the
# app's (cpuSeconds), over how many seconds (windowSeconds), and how much longer ~/.sbx/busy-until
# holds the sandbox (heldForSeconds). SBX_UNUSED_SECONDS is how long sbx has seen no use: the window
# is never longer, so a pause in between doesn't thin out the work since.
set -euo pipefail
: "${SBX_UNUSED_SECONDS:?}"

directory="$HOME/.sbx"
reading="$directory/activity-reading"
mkdir -p "$directory"
now=$(date +%s)

held_for=0
busy_until=""
if [ -r "$directory/busy-until" ]; then read -r busy_until < "$directory/busy-until" || true; fi
if [[ "$busy_until" =~ ^[0-9]{1,12}$ ]] && [ "$((10#$busy_until))" -gt "$now" ]; then
  held_for=$((10#$busy_until - now))
fi

previous=/dev/null
if [ -r "$reading" ]; then previous="$reading"; fi
ticks_per_second=$(getconf CLK_TCK 2>/dev/null || echo 100)
sshd_pid=0
if [ -r /run/sbx-sshd.pid ]; then read -r sshd_pid < /run/sbx-sshd.pid || true; fi

# A process's ticks include its children's once it has waited for them, so a build's short-lived
# commands count through the shell or agent that ran them. Each process is known by its pid and
# start time, as a pid is reused. Left out: what already ran when sbx's sshd started (the VM's own
# services, such as the provider's agent), sshd, websocat and the tunnel's cloudflared themselves (a person's shell under sshd
# counts), every process under process-compose (the app) or under this probe, and the deadline in
# the VM that the provider's command runs it under (its parent).
{ cat /proc/[0-9]*/stat 2>/dev/null || true; } | awk \
  -v previous="$previous" -v next_reading="$reading.next" -v self="$$" -v self_parent="$PPID" \
  -v now="$now" \
  -v unused="$SBX_UNUSED_SECONDS" -v ticks_per_second="$ticks_per_second" -v held_for="$held_for" \
  -v sshd_pid="$sshd_pid" '
  FILENAME == previous {
    if ($1 == "time") { previous_time = $2; next }
    key = $1 " " $2
    previous_ticks[key] = $5
    previous_parent[key] = $3 " " $4
    next
  }
  {
    name = $0; sub(/^[0-9]+ \(/, "", name); sub(/\) [^)]*$/, "", name)
    fields = $0; sub(/^.*\) /, "", fields); split(fields, field, " ")
    pid = $1
    parent[pid] = field[2]
    command_name[pid] = name
    ticks[pid] = field[12] + field[13] + field[14] + field[15]
    started[pid] = field[20]
  }
  function left_out(pid,    ancestor, depth) {
    if (started[pid] < services_started) return 1
    if (pid == 2 || parent[pid] == 2) return 1
    if (pid == self_parent) return 1
    if (command_name[pid] ~ /^(sshd|websocat|cloudflared)/) return 1
    for (ancestor = pid; (ancestor in parent) && depth < 128; ancestor = parent[ancestor]) {
      if (ancestor == self || command_name[ancestor] == "process-compose") return 1
      depth++
    }
    return 0
  }
  END {
    services_started = 0
    if (sshd_pid in started) services_started = started[sshd_pid]
    print "time " now > next_reading
    for (pid in parent) {
      if (left_out(pid)) continue
      key = pid " " started[pid]
      counted[key] = 1
      used += ticks[pid]
      if (key in previous_ticks) used -= previous_ticks[key]
      parent_started = 0
      if (parent[pid] in started) parent_started = started[parent[pid]]
      print key, parent[pid], parent_started, ticks[pid] > next_reading
    }
    # A process gone since, which its parent waited for, now counts in the ticks of that parent.
    for (key in previous_ticks) {
      if (!(key in counted) && (previous_parent[key] in counted)) used -= previous_ticks[key]
    }
    if (used < 0) used = 0
    window = unused
    if (previous_time > 0 && now >= previous_time && now - previous_time < window) {
      window = now - previous_time
    }
    if (window < 1) window = 1
    printf "{\"cpuSeconds\":%.2f,\"windowSeconds\":%d,\"heldForSeconds\":%d}\n", used / ticks_per_second, window, held_for
  }
' "$previous" -
mv "$reading.next" "$reading"
