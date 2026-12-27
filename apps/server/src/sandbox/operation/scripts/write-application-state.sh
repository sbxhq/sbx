#!/usr/bin/env bash
# Writes what sbx did with the app into the VM, for sbx-app and the shells' notice
# (SBX_APPLICATION_NOTICE_HOOK): its state, the status text, the notice (an id line, then the text;
# empty for none) and the same as JSON. Installs sbx-app (SBX_APP_HELPER) and hooks bash and zsh to
# the notice. Each file is replaced whole, so a shell never reads half of one.
set -euo pipefail
: "${SBX_APPLICATION_STATE:?}" "${SBX_APPLICATION_STATUS:?}" "${SBX_APPLICATION_JSON:?}"
: "${SBX_APP_HELPER:?}" "${SBX_APPLICATION_NOTICE_HOOK:?}"

# A provider that blocks sudo runs this as root.
as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

install_file() {
  local path="$1" mode="$2" content="$3"
  if [ "$(cat "$path" 2> /dev/null)" = "$content" ]; then return; fi
  printf '%s\n' "$content" | as_root tee "$path.sbx" > /dev/null
  as_root chmod "$mode" "$path.sbx"
  as_root mv "$path.sbx" "$path"
}

directory=/var/lib/sbx/application
hook=/etc/sbx/application-notice.sh
as_root mkdir -p "$directory" /etc/sbx
as_root chmod 755 "$directory"

install_file "$directory/state" 644 "$SBX_APPLICATION_STATE"
install_file "$directory/status" 644 "$SBX_APPLICATION_STATUS"
install_file "$directory/application.json" 644 "$SBX_APPLICATION_JSON"
if [ -n "${SBX_APPLICATION_NOTICE:-}" ]; then
  install_file "$directory/notice" 644 "$SBX_APPLICATION_NOTICE"
else
  as_root rm -f "$directory/notice"
fi

install_file /usr/local/bin/sbx-app 755 "$SBX_APP_HELPER"
install_file "$hook" 644 "$SBX_APPLICATION_NOTICE_HOOK"

# Interactive bash doesn't read BASH_ENV; zsh reads zshenv before every command.
for rc in /etc/bash.bashrc /etc/zsh/zshenv; do
  if [ "$rc" = /etc/zsh/zshenv ] && [ ! -d /etc/zsh ]; then continue; fi
  if ! grep -qxF ". $hook" "$rc" 2> /dev/null; then
    { cat "$rc" 2> /dev/null || true; echo ". $hook"; } | as_root tee "$rc.sbx" > /dev/null
    as_root mv "$rc.sbx" "$rc"
  fi
done
