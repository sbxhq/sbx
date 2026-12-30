#!/bin/sh
# Installs the sbx CLI: curl -fsSL https://<sbx>/install.sh | sh
#
# Downloads the newest `cli-v*` release's binary for this machine from the public releases
# repository (`CLI_RELEASES_REPOSITORY` in the contract), checks it against the digest GitHub
# lists for it, and puts it in ~/.local/bin, or in SBX_INSTALL_DIR. POSIX sh, as it is piped to
# `sh`; the whole script is one function called on its last line, so a download cut short runs
# nothing.

set -eu

RELEASES_REPOSITORY="sbxhq/sbx"

fail() {
  printf 'sbx install: %s\n' "$1" >&2
  exit 1
}

platform() {
  case "$(uname -s)" in
    Darwin) system=darwin ;;
    Linux) system=linux ;;
    *) fail "sbx runs on macOS and Linux here; on Windows, download sbx-windows-x64.exe from https://github.com/$RELEASES_REPOSITORY/releases." ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) architecture=x64 ;;
    arm64 | aarch64) architecture=arm64 ;;
    *) fail "there is no sbx for $(uname -m)." ;;
  esac
  # A shell under Rosetta reports x86_64 on Apple silicon, which runs the arm64 binary natively.
  if [ "$system" = darwin ] && [ "$architecture" = x64 ] &&
    [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    architecture=arm64
  fi
  printf 'sbx-%s-%s' "$system" "$architecture"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

# GitHub answers JSON indented or on one line, either at any time. This puts each field on a line of
# its own; a quote inside a value stays escaped, so no text in one reads as a field.
fields_of() {
  printf '%s\n' "$1" | tr '{},' '\n\n\n' | sed 's/^[[:space:]]*//; s/":[[:space:]]*/": /'
}

install_sbx() {
  command -v curl >/dev/null 2>&1 || fail "it needs curl."
  asset=$(platform)
  install_dir="${SBX_INSTALL_DIR:-$HOME/.local/bin}"

  # The repository releases more than the CLI, newest first. A release's tag_name comes before its
  # prerelease.
  releases=$(curl -fsSL -H 'Accept: application/vnd.github+json' \
    "https://api.github.com/repos/$RELEASES_REPOSITORY/releases?per_page=100") ||
    fail "couldn't read sbx's releases from GitHub."
  tag=$(fields_of "$releases" | awk '
    /^"tag_name": / { tag = $2; gsub(/"/, "", tag) }
    /^"prerelease": false/ && tag ~ /^cli-v/ { print tag; exit }
  ')
  [ -n "$tag" ] || fail "there is no sbx CLI release yet."

  release=$(curl -fsSL -H 'Accept: application/vnd.github+json' \
    "https://api.github.com/repos/$RELEASES_REPOSITORY/releases/tags/$tag") ||
    fail "couldn't read release $tag from GitHub."
  digest=$(fields_of "$release" | awk -v name="\"$asset\"" '
    $1 == "\"name\":" { matched = ($2 == name) }
    matched && $1 == "\"digest\":" { value = $2; gsub(/"/, "", value); sub(/^sha256:/, "", value); print value; exit }
  ')
  [ -n "$digest" ] || fail "release $tag has no $asset."

  temporary_dir=$(mktemp -d)
  trap 'rm -rf "$temporary_dir"' EXIT
  printf 'Downloading sbx %s (%s)\n' "${tag#cli-v}" "$asset"
  curl -fsSL -o "$temporary_dir/sbx" \
    "https://github.com/$RELEASES_REPOSITORY/releases/download/$tag/$asset" ||
    fail "couldn't download $asset."
  [ "$(sha256_of "$temporary_dir/sbx")" = "$digest" ] ||
    fail "the download doesn't match the digest GitHub lists for $asset; nothing was installed."

  chmod 755 "$temporary_dir/sbx"
  mkdir -p "$install_dir"
  mv "$temporary_dir/sbx" "$install_dir/sbx"
  printf 'Installed sbx in %s\n' "$install_dir/sbx"
  # A release from before it had this answers with its help, which isn't shown.
  if completion=$("$install_dir/sbx" completion-setup 2>/dev/null </dev/null) && [ -n "$completion" ]; then
    printf '%s\n' "$completion"
  fi

  case ":$PATH:" in
    *":$install_dir:"*) ;;
    *) printf '%s is not on your PATH. Add it, or run sbx as %s.\n' "$install_dir" "$install_dir/sbx" ;;
  esac
  printf 'Next, sign in: sbx login <your sbx URL>\n'
}

install_sbx
