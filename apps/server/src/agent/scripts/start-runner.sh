#!/usr/bin/env bash
# Starts the vendor's runner for an agent session: SBX_RUNNER_PREPARE, then SBX_RUNNER_COMMAND
# detached, in a session of its own, so a pause can stop its whole process group (~/.sbx/runner.pid)
# and the provider command that started it can return. Stops the runner started before first, since its
# token may have expired. Fails, with the runner's last lines, when it ends within
# SBX_RUNNER_GRACE_SECONDS. BASH_ENV makes each of the runner's bash commands read the app's env as
# it is then, since the app may start after the runner.
set -euo pipefail
: "${SBX_RUNNER_COMMAND:?}" "${SBX_RUNNER_GRACE_SECONDS:?}" "${SBX_STOP_RUNNER:?}" "${SBX_ENV_HOOK:?}"
: "${SBX_AGENT_COMMAND_MARKER:?}"

directory="$HOME/.sbx"
pid_file="$directory/runner.pid"
log_file="$directory/runner.log"
mkdir -p "$directory"

bash -c "$SBX_STOP_RUNNER"
bash -c "${SBX_RUNNER_PREPARE:-true}"

command="$SBX_RUNNER_COMMAND"
grace="$SBX_RUNNER_GRACE_SECONDS"
unset SBX_RUNNER_PREPARE SBX_RUNNER_COMMAND SBX_RUNNER_GRACE_SECONDS SBX_STOP_RUNNER
# The shells the runner starts read BASH_ENV: the app's env, then sbx's notice about the app
# (application-notice.sh), so the agent learns what sbx did. BASH_ENV names one file, so this one
# sources both. The runner runs shells of its own too (Amp's bootstrap runs its server's commands),
# whose output no agent reads, so only a shell with the vendor's marker of an agent's command reads
# the notice, and marks it seen in a file of the agent's own, apart from people's shells over SSH.
notice_hook=/etc/sbx/application-notice.sh
runner_hook="$directory/runner-bash-env.sh"
printf '%s\n' "if [ -r $SBX_ENV_HOOK ]; then . $SBX_ENV_HOOK; fi" \
  "if [ -n \"\${$SBX_AGENT_COMMAND_MARKER:-}\" ] && [ -r $notice_hook ]; then __sbx_notice_seen_file=$directory/agent-notice-seen; . $notice_hook; fi" \
  > "$runner_hook"
unset SBX_ENV_HOOK SBX_AGENT_COMMAND_MARKER
# shellcheck disable=SC2016 # Expanded by the runner's own shells; the first is its group's leader.
setsid bash -c 'echo "$$ $(cat /proc/sys/kernel/random/boot_id)" > "$1"; exec bash -c '"'"'export BASH_ENV="$1"; eval "$2"'"'"' runner "$3" "$2"' \
  runner "$pid_file" "$command" "$runner_hook" < /dev/null > "$log_file" 2>&1 &

runner_lives() {
  read -r group _ < "$pid_file" 2> /dev/null && kill -0 -- "-$group" 2> /dev/null
}
# A refused token ends the runner after a round trip to the vendor, so it is watched for a while.
deadline=$((SECONDS + grace))
while ((SECONDS < deadline)); do
  sleep 0.5
  if [ -e "$pid_file" ] && ! runner_lives; then break; fi
done
if runner_lives; then exit 0; fi
echo "The runner ended:"
tail -n 20 "$log_file"
exit 1
