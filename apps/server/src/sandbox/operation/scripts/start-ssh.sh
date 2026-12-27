#!/usr/bin/env bash
# Starts sbx's own sshd on 127.0.0.1:SBX_SSHD_PORT and websocat on SBX_WEBSOCAT_PORT, which
# carries sbx's relay to it, and websocat on SBX_PROCESS_API_PORT, which passes sbx's requests for
# the processes and their logs to process-compose's socket, unless they run already (a resume that
# kept memory). sshd lets the
# login user (SBX_SSH_USER) in with whatever key is offered: only the relay and sbx itself reach it,
# after sbx's own check. That user is root where the provider blocks sudo, and its sessions get the
# sandbox user's home (SBX_SSH_HOME), where the recipe's tools and the checkout are. A command they
# run gets a login shell, as sbx's own commands do. A provider's port can be public, so both
# listeners ask for the sandbox's guard token (SBX_GUARD_TOKEN), which only sbx sends: websocat
# accepts only its path, and process-compose only requests with it (start-processes.sh).
set -euo pipefail
: "${SBX_SSHD_PORT:?}" "${SBX_WEBSOCAT_PORT:?}" "${SBX_PROCESS_API_PORT:?}" "${SBX_SSH_USER:?}" "${SBX_SSH_HOME:?}" "${SBX_GUARD_TOKEN:?}"

# A provider that blocks sudo runs this as root.
as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi
}

directory=/etc/sbx/ssh
config="$directory/sshd_config"
host_key="$directory/ssh_host_ed25519_key"
pid_file=/run/sbx-sshd.pid
log_directory="$HOME/.sbx"
mkdir -p "$log_directory"
# Written whole and moved into place: process-compose may be reading it as it starts.
(umask 077 && printf '%s' "$SBX_GUARD_TOKEN" > "$log_directory/guard-token.$$" &&
  mv "$log_directory/guard-token.$$" "$log_directory/guard-token")

permit_root_login=no
if [ "$SBX_SSH_USER" = root ]; then permit_root_login=prohibit-password; fi

# sshd refuses to start without its privilege separation directory, owned by root.
as_root mkdir -p "$directory" /run/sshd
as_root chmod 755 /run/sshd
if ! as_root test -f "$host_key"; then
  as_root ssh-keygen -q -t ed25519 -N '' -f "$host_key"
fi
sshd_config="$(cat <<EOF
ListenAddress 127.0.0.1
Port $SBX_SSHD_PORT
HostKey $host_key
PidFile $pid_file
AllowUsers $SBX_SSH_USER
PermitRootLogin $permit_root_login
PasswordAuthentication no
KbdInteractiveAuthentication no
AuthorizedKeysFile none
AuthorizedKeysCommand /usr/bin/echo %t %k
AuthorizedKeysCommandUser nobody
UsePAM yes
AllowTcpForwarding yes
AllowStreamLocalForwarding yes
X11Forwarding no
PrintMotd no
AcceptEnv LANG LC_*
SetEnv HOME=$SBX_SSH_HOME SBX_SSH_SESSION=1 BASH_ENV=/etc/sbx/application-notice.sh
Subsystem sftp internal-sftp
EOF
)"
config_changed=false
if [ "$(as_root cat "$config" 2>/dev/null)" != "$sshd_config" ]; then
  printf '%s\n' "$sshd_config" | as_root tee "$config" >/dev/null
  config_changed=true
fi

# sshd runs a command (`ssh <host> <command>`) in a non-login bash, which skips /etc/profile.d (mise's
# shims, the recipe's ENV): Ubuntu's bash reads only /etc/bash.bashrc and ~/.bashrc for it, and both
# return early when not interactive. So /etc/bash.bashrc first runs the command again in a login
# shell, as sbx's own run. Only this sshd sets SBX_SSH_SESSION, on its one SetEnv line (sshd ignores
# a second), so another sshd's sessions are left alone.
hook="$directory/login-shell.bash"
hook_script="$(cat <<'EOF'
if [ -n "${SBX_SSH_SESSION-}" ]; then
  unset SBX_SSH_SESSION
  if [ -n "${BASH_EXECUTION_STRING-}" ]; then exec "$BASH" -lc "$BASH_EXECUTION_STRING"; fi
fi
EOF
)"
if [ "$(as_root cat "$hook" 2>/dev/null)" != "$hook_script" ]; then
  printf '%s\n' "$hook_script" | as_root tee "$hook" >/dev/null
fi
if ! grep -qxF ". $hook" /etc/bash.bashrc 2>/dev/null; then
  { echo ". $hook"; cat /etc/bash.bashrc 2>/dev/null || true; } | as_root tee /etc/bash.bashrc.sbx >/dev/null
  as_root mv /etc/bash.bashrc.sbx /etc/bash.bashrc
fi

listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# Whether they answer, not a pid file or a process list: a VM restored from a memory snapshot can
# keep a pid file whose sshd is gone, or whose pid another process has now.
if listening "$SBX_SSHD_PORT"; then
  # Only a changed config is read again: sshd restarts to read it, and refuses connections meanwhile,
  # such as the operation's own, which opens while this runs.
  if [ "$config_changed" = true ] && as_root test -f "$pid_file"; then
    as_root kill -HUP "$(as_root cat "$pid_file")"
  fi
else
  as_root /usr/sbin/sshd -f "$config" -E "$log_directory/sshd.log"
fi

# websocat takes the token once, as it starts: one started with another token (sbx's secret
# rotated, or started before the guard) is replaced, ending its connections, so it never keeps
# refusing sbx. Only a hash of the token is kept beside it.
guard_fingerprint="$(printf '%s' "$SBX_GUARD_TOKEN" | sha256sum | cut -d ' ' -f 1)"
websocat_guard="$log_directory/websocat-guard"
if listening "$SBX_WEBSOCAT_PORT" &&
  [ "$(cat "$websocat_guard" 2>/dev/null)" != "$guard_fingerprint" ]; then
  pkill -TERM -f "^(\S*/)?websocat .*ws-l:0.0.0.0:$SBX_WEBSOCAT_PORT" || true
  for _ in $(seq 40); do listening "$SBX_WEBSOCAT_PORT" || break; sleep 0.25; done
  if listening "$SBX_WEBSOCAT_PORT"; then
    echo "websocat on port $SBX_WEBSOCAT_PORT, started with another token, didn't stop"
    exit 1
  fi
fi
if ! listening "$SBX_WEBSOCAT_PORT"; then
  printf '%s' "$guard_fingerprint" > "$websocat_guard"
  # Its pings keep the provider's proxy from dropping a connection nobody types in.
  setsid websocat --binary --ping-interval 30 --restrict-uri "/$SBX_GUARD_TOKEN" \
    "ws-l:0.0.0.0:$SBX_WEBSOCAT_PORT" \
    "tcp:127.0.0.1:$SBX_SSHD_PORT" </dev/null >>"$log_directory/websocat.log" 2>&1 &
fi

if ! listening "$SBX_PROCESS_API_PORT"; then
  # A byte stream to the socket, so HTTP and a log's WebSocket pass as they are. The socket is the
  # one start-processes.sh makes; a request before it exists is refused, and the next one connects.
  setsid websocat --binary --exit-on-eof "tcp-l:0.0.0.0:$SBX_PROCESS_API_PORT" \
    "unix:$HOME/.sbx/process-compose.sock" </dev/null >>"$log_directory/process-api.log" 2>&1 &
fi

for _ in $(seq 40); do
  if listening "$SBX_SSHD_PORT" && listening "$SBX_WEBSOCAT_PORT" && listening "$SBX_PROCESS_API_PORT"; then exit 0; fi
  sleep 0.25
done
listening "$SBX_SSHD_PORT" || { echo "sshd isn't listening on $SBX_SSHD_PORT:"; as_root tail -n 20 "$log_directory/sshd.log" || true; }
listening "$SBX_WEBSOCAT_PORT" || { echo "websocat isn't listening on $SBX_WEBSOCAT_PORT:"; tail -n 20 "$log_directory/websocat.log" || true; }
listening "$SBX_PROCESS_API_PORT" || { echo "websocat isn't listening on $SBX_PROCESS_API_PORT:"; tail -n 20 "$log_directory/process-api.log" || true; }
exit 1
