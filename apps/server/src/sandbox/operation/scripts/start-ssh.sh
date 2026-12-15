#!/usr/bin/env bash
# Starts sbx's own sshd on 127.0.0.1:SBX_SSHD_PORT and websocat on SBX_WEBSOCAT_PORT, which
# carries sbx's relay to it, unless they run already (a resume that kept memory). sshd lets the
# login user (SBX_SSH_USER) in with whatever key is offered: only the relay and sbx itself reach it,
# after sbx's own check. That user is root where the provider blocks sudo, and its sessions get the
# sandbox user's home (SBX_SSH_HOME), where the recipe's tools and the checkout are. A command they
# run gets a login shell, as sbx's own commands do.
set -euo pipefail
: "${SBX_SSHD_PORT:?}" "${SBX_WEBSOCAT_PORT:?}" "${SBX_SSH_USER:?}" "${SBX_SSH_HOME:?}"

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
SetEnv HOME=$SBX_SSH_HOME SBX_SSH_SESSION=1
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

if ! listening "$SBX_WEBSOCAT_PORT"; then
  # Its pings keep the provider's proxy from dropping a connection nobody types in.
  setsid websocat --binary --ping-interval 30 "ws-l:0.0.0.0:$SBX_WEBSOCAT_PORT" \
    "tcp:127.0.0.1:$SBX_SSHD_PORT" </dev/null >>"$log_directory/websocat.log" 2>&1 &
fi

for _ in $(seq 40); do
  if listening "$SBX_SSHD_PORT" && listening "$SBX_WEBSOCAT_PORT"; then exit 0; fi
  sleep 0.25
done
listening "$SBX_SSHD_PORT" || { echo "sshd isn't listening on $SBX_SSHD_PORT:"; as_root tail -n 20 "$log_directory/sshd.log" || true; }
listening "$SBX_WEBSOCAT_PORT" || { echo "websocat isn't listening on $SBX_WEBSOCAT_PORT:"; tail -n 20 "$log_directory/websocat.log" || true; }
exit 1
