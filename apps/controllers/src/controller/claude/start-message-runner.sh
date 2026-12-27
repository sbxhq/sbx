#!/bin/sh
# Starts a runner whose only job is to show the session's person why sbx didn't start it: its
# checkout hook (or command hook) prints SBX_MESSAGE, which Claude shows under View details, and exits
# with SBX_MESSAGE_EXIT (2: refused, 1: may pass; Claude retries either up to three times).
# The runner registers with the session's work order, in SELF_HOSTED_RUNNER_ENVIRONMENT_SECRET,
# in a session of its own and a home of its own, so it outlives this hook and sees none of the
# controller's files. It exits once Claude has its failure; a time limit stops it otherwise, and its
# directory goes with it. This script fails when the runner is gone within a few seconds (no
# claude, or a work order Claude refused), so the hook can say why itself.
set -eu
directory="$(mktemp -d)"
mkdir -p "$directory/hooks" "$directory/base" "$directory/home"
printf '%s\n' "$SBX_MESSAGE" > "$directory/message"
# checkout runs only for a session's repositories, so a session without one would reach the
# command hook, which replaces Claude Code itself: both fail with the message, so no session runs.
for hook in checkout command; do
  cat > "$directory/hooks/$hook" <<HOOK
#!/bin/sh
cat '$directory/message' >&2
exit $SBX_MESSAGE_EXIT
HOOK
  chmod 700 "$directory/hooks/$hook"
done
unset SBX_MESSAGE SBX_MESSAGE_EXIT
command -v claude > /dev/null
# shellcheck disable=SC2016 # the inner shell expands "$1", the directory passed to it
HOME="$directory/home" setsid sh -c 'timeout 15m claude self-hosted-runner --capacity 1 --base-dir "$1/base" --hooks-dir "$1/hooks" --health-port 0; rm -rf "$1"' \
  sh "$directory" < /dev/null > /dev/null 2>&1 &
runner=$!
sleep 3
kill -0 "$runner"
