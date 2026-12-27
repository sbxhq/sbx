#!/usr/bin/env bash
# How git and gh in a sandbox act on GitHub. As git's credential helper for https://github.com
# (`sbx-github credential get`) it answers with the token sbx gives this sandbox; run as `gh` (a
# link to it) it runs the real gh with that token, unless GH_TOKEN is set, and answers gh's own git
# credential helper the same way. It asks sbx on every call, so a refreshed token, or a link made
# meanwhile, counts at once, and names the person in commits while git names no one.
set -euo pipefail

real_gh=/usr/bin/gh
access_file="$HOME/.config/sbx/github"

# sbx's answer for this sandbox, as JSON; nothing when it can't be asked.
github_access() {
  [ -r "$access_file" ] || return 0
  local SBX_API_URL SBX_SANDBOX_CREDENTIAL
  # shellcheck source=/dev/null
  . "$access_file"
  curl --silent --show-error --fail --max-time 15 --request POST \
    --header "authorization: Bearer $SBX_SANDBOX_CREDENTIAL" \
    "$SBX_API_URL/api/sandboxes/github-token" ||
    echo "sbx-github: sbx at $SBX_API_URL didn't answer, so this goes on without sbx's token." >&2
}

# Prints why the sandbox can't push, and names the person in commits unless git names someone.
apply_access() {
  local access=$1 note email
  note=$(jq -r '.note // empty' <<<"$access")
  if [ -n "$note" ]; then echo "sbx-github: $note" >&2; fi
  email=$(jq -r '.person.email // empty' <<<"$access")
  if [ -n "$email" ] && [ -z "$(git config --global user.email || true)" ]; then
    git config --global user.name "$(jq -r '.person.name' <<<"$access")"
    git config --global user.email "$email"
  fi
}

# Answers git's credential request on stdin for operation $1 with sbx's token; fails when sbx has
# none, so a caller can ask another helper. The answer is the same for every GitHub URL.
answer_credential() {
  local access token
  cat >/dev/null
  if [ "${1:-}" != get ]; then return 0; fi
  access=$(github_access)
  if [ -z "$access" ]; then return 1; fi
  apply_access "$access"
  token=$(jq -r '.token // empty' <<<"$access")
  if [ -z "$token" ]; then return 1; fi
  printf 'username=x-access-token\npassword=%s\n' "$token"
}

if [ "$(basename "$0")" = gh ]; then
  if [ ! -x "$real_gh" ]; then
    echo "gh isn't installed in this sandbox's image; build its connection's base image again." >&2
    exit 127
  fi
  # A provider's image may point git at gh (`gh auth setup-git`, as Boat's does): sbx answers first.
  if [ "${1:-}" = auth ] && [ "${2:-}" = git-credential ]; then
    request=$(cat)
    if printf '%s\n' "$request" | answer_credential "${3:-}"; then exit 0; fi
    printf '%s\n' "$request" | exec "$real_gh" "$@"
  fi
  # Only GH_TOKEN overrides sbx's token: a provider may set GITHUB_TOKEN for its own GitHub App, as
  # Boat does, and gh prefers GH_TOKEN to it.
  if [ -n "${GH_TOKEN:-}" ]; then exec "$real_gh" "$@"; fi
  access=$(github_access)
  if [ -z "$access" ]; then exec "$real_gh" "$@"; fi
  apply_access "$access"
  token=$(jq -r '.token // empty' <<<"$access")
  if [ -z "$token" ]; then exec "$real_gh" "$@"; fi
  GH_TOKEN=$token exec "$real_gh" "$@"
fi

if [ "${1:-}" != credential ]; then
  echo "usage: sbx-github credential get, as git's credential helper; or run it as gh" >&2
  exit 2
fi
answer_credential "${2:-}" || true
