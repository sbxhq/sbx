#!/usr/bin/env bash
# Runs the sandbox's tunnel connector with TUNNEL_TOKEN, which cloudflared reads from its env, so the
# token is never in a command line. A connector already running with the same token (a resume that
# kept memory) is kept; one with another token, from a tunnel that was closed, is replaced. A VM whose
# image predates cloudflared gets the pinned release, checked, in ~/.sbx/bin.
set -euo pipefail
: "${TUNNEL_TOKEN:?}" "${SBX_CLOUDFLARED_VERSION:?}" "${SBX_CLOUDFLARED_SHA256_AMD64:?}" "${SBX_CLOUDFLARED_SHA256_ARM64:?}"

state_directory="$HOME/.sbx"
pid_file="$state_directory/tunnel.pid"
token_hash_file="$state_directory/tunnel.token-hash"
log_file="$state_directory/tunnel.log"
mkdir -p "$state_directory/bin"

cloudflared="$(command -v cloudflared || true)"
if [ -z "$cloudflared" ]; then
  cloudflared="$state_directory/bin/cloudflared"
  if [ ! -x "$cloudflared" ]; then
    case "$(uname -m)" in
      aarch64) architecture=arm64 expected="$SBX_CLOUDFLARED_SHA256_ARM64" ;;
      *) architecture=amd64 expected="$SBX_CLOUDFLARED_SHA256_AMD64" ;;
    esac
    curl -fsSL "https://github.com/cloudflare/cloudflared/releases/download/$SBX_CLOUDFLARED_VERSION/cloudflared-linux-$architecture" -o "$cloudflared.download"
    echo "$expected  $cloudflared.download" | sha256sum -c - >/dev/null
    chmod 755 "$cloudflared.download"
    mv "$cloudflared.download" "$cloudflared"
  fi
fi

token_hash="$(printf '%s' "$TUNNEL_TOKEN" | sha256sum | cut -d' ' -f1)"
boot_id="$(cat /proc/sys/kernel/random/boot_id)"

# The connector this script started, if it still runs: the pid file names it with the boot it
# started in, since a VM that booted again keeps the file and may give its pid to another process.
running_connector() {
  local pid boot
  read -r pid boot <"$pid_file" 2>/dev/null || return 1
  [ "$boot" = "$boot_id" ] || return 1
  [ -r "/proc/$pid/cmdline" ] || return 1
  tr '\0' ' ' <"/proc/$pid/cmdline" | grep -q "cloudflared tunnel --no-autoupdate run" || return 1
  echo "$pid"
}

if connector_pid="$(running_connector)"; then
  if [ "$(cat "$token_hash_file" 2>/dev/null)" = "$token_hash" ]; then
    echo "The tunnel's connector is running."
    exit 0
  fi
  kill "$connector_pid" 2>/dev/null || true
fi

# A fresh log, so an earlier connector's lines don't read as this one's; its own session, so it
# outlives this command and the provider's process for it.
: >"$log_file"
setsid "$cloudflared" tunnel --no-autoupdate run >>"$log_file" 2>&1 </dev/null &
connector_pid=$!
echo "$connector_pid $boot_id" >"$pid_file"
printf '%s' "$token_hash" >"$token_hash_file"

# Up once it holds a connection to the edge; the log says why when it doesn't.
for _ in $(seq 1 30); do
  if grep -q "Registered tunnel connection" "$log_file" 2>/dev/null; then
    echo "The tunnel's connector started."
    exit 0
  fi
  if ! kill -0 "$connector_pid" 2>/dev/null; then break; fi
  sleep 1
done
# One that didn't register is stopped, so it can't hold the tunnel open once it is closed.
kill "$connector_pid" 2>/dev/null || true
tail -n 20 "$log_file" >&2
exit 1
