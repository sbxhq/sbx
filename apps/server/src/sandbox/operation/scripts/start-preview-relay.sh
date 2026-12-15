#!/usr/bin/env bash
# Starts sbx's preview relay, Caddy on every address at SBX_RELAY_PORT, unless it answers already (a
# resume that kept memory). It forwards to 127.0.0.1 at the port SBX_RELAY_PORT_HEADER names, as
# `localhost:<port>`. Its own answers are 502s starting with SBX_RELAY_ANSWER, so sbx tells them from
# the provider's and the app's. Without Caddy (an older base image) previews reach the ports directly.
set -euo pipefail
: "${SBX_RELAY_PORT:?}" "${SBX_RELAY_PORT_HEADER:?}" "${SBX_RELAY_ANSWER:?}"

if ! command -v caddy >/dev/null; then
  echo "This VM's image has no Caddy: previews reach its ports directly."
  exit 0
fi

directory="$HOME/.sbx"
config="$directory/Caddyfile"
pid_file="$directory/preview-relay.pid"
log_file="$directory/preview-relay.log"
mkdir -p "$directory"

# Any port, but only digits and only 127.0.0.1: the provider's endpoint lets in only sbx, which
# forwards only the recipe's previews. No forwarded headers, since Rails' host check reads
# X-Forwarded-Host before Host.
caddyfile="$(cat <<EOF
{
	admin off
	persist_config off
	auto_https off
}

http://:$SBX_RELAY_PORT {
	@relayed header_regexp $SBX_RELAY_PORT_HEADER ^[1-9][0-9]{0,4}\$
	handle @relayed {
		reverse_proxy 127.0.0.1:{header.$SBX_RELAY_PORT_HEADER} {
			header_up Host localhost:{header.$SBX_RELAY_PORT_HEADER}
			header_up -$SBX_RELAY_PORT_HEADER
			header_up -X-Forwarded-For
			header_up -X-Forwarded-Host
			header_up -X-Forwarded-Proto
			header_up -Via
			flush_interval -1
		}
	}
	handle {
		respond "$SBX_RELAY_ANSWER name a port" 502
	}
	handle_errors {
		respond "$SBX_RELAY_ANSWER nothing answers on that port" 502
	}
}
EOF
)"
config_changed=false
if [ "$(cat "$config" 2>/dev/null)" != "$caddyfile" ]; then
  printf '%s\n' "$caddyfile" >"$config"
  config_changed=true
fi

listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# With its admin API off, Caddy reads a changed config only when it starts again.
if listening "$SBX_RELAY_PORT" && [ "$config_changed" = true ] && [ -f "$pid_file" ]; then
  kill "$(cat "$pid_file")" 2>/dev/null || true
  for _ in $(seq 40); do
    if ! listening "$SBX_RELAY_PORT"; then break; fi
    sleep 0.25
  done
fi

if ! listening "$SBX_RELAY_PORT"; then
  setsid caddy run --config "$config" --adapter caddyfile --pidfile "$pid_file" \
    </dev/null >>"$log_file" 2>&1 &
fi

for _ in $(seq 40); do
  if listening "$SBX_RELAY_PORT"; then exit 0; fi
  sleep 0.25
done
echo "The preview relay isn't listening on $SBX_RELAY_PORT:"
tail -n 20 "$log_file" || true
exit 1
