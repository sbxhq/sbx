#!/usr/bin/env bash
# Writes SBX_APPLICATION_ENV to SBX_ENV_FILE and makes login and interactive shells source it
# through SBX_ENV_HOOK. Replaced in one move, so a shell never reads half a file.
set -euo pipefail
: "${SBX_APPLICATION_ENV?}" "${SBX_ENV_FILE:?}" "${SBX_ENV_HOOK:?}"

# A provider that blocks sudo runs this as root.
as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

mkdir -p "$(dirname "$SBX_ENV_FILE")"
(umask 077 && printf '%s' "$SBX_APPLICATION_ENV" > "$SBX_ENV_FILE.new")
mv "$SBX_ENV_FILE.new" "$SBX_ENV_FILE"

hook_script="if [ -r $SBX_ENV_FILE ]; then . $SBX_ENV_FILE; fi"
if [ "$(as_root cat "$SBX_ENV_HOOK" 2> /dev/null)" != "$hook_script" ]; then
  as_root mkdir -p "$(dirname "$SBX_ENV_HOOK")"
  printf '%s\n' "$hook_script" | as_root tee "$SBX_ENV_HOOK" > /dev/null
fi
# After sbx-env.sh, the Dockerfile's ENV, so the app's env wins over it.
profile=/etc/profile.d/sbx-sandbox-env.sh
if [ "$(as_root cat "$profile" 2> /dev/null)" != ". $SBX_ENV_HOOK" ]; then
  printf '%s\n' ". $SBX_ENV_HOOK" | as_root tee "$profile" > /dev/null
fi
if ! grep -qxF ". $SBX_ENV_HOOK" /etc/bash.bashrc 2> /dev/null; then
  printf '%s\n' ". $SBX_ENV_HOOK" | as_root tee -a /etc/bash.bashrc > /dev/null
fi
