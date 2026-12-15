#!/usr/bin/env bash
# Lets git and gh in the VM ask sbx for what to act with on GitHub: the sandbox's credential and
# SBX_API_URL where sbx-github (SBX_GITHUB_HELPER) reads them, the helper installed as git's
# credential helper for GitHub and as gh, and, with SBX_GIT_USER_NAME and SBX_GIT_USER_EMAIL, the
# person named in commits unless git names someone already.
set -euo pipefail
: "${SBX_API_URL:?}" "${SBX_SANDBOX_CREDENTIAL:?}" "${SBX_GITHUB_HELPER:?}"

mkdir -p "$HOME/.config/sbx"
(
  umask 077
  printf 'SBX_API_URL=%q\nSBX_SANDBOX_CREDENTIAL=%q\n' "$SBX_API_URL" "$SBX_SANDBOX_CREDENTIAL" \
    >"$HOME/.config/sbx/github"
)

printf '%s' "$SBX_GITHUB_HELPER" | sudo tee /usr/local/bin/sbx-github >/dev/null
sudo chmod 755 /usr/local/bin/sbx-github
sudo ln -sfn /usr/local/bin/sbx-github /usr/local/bin/gh
sudo git config --system --replace-all credential.https://github.com.helper \
  '!/usr/local/bin/sbx-github credential'
# A provider's image may set its own helper in the user's config, which drops the system one
# (Boat's `gh auth setup-git` does), so the user's config names sbx-github too.
git config --global --replace-all credential.https://github.com.helper \
  '!/usr/local/bin/sbx-github credential'

if [ -n "${SBX_GIT_USER_EMAIL:-}" ] && [ -z "$(git config --global user.email || true)" ]; then
  git config --global user.name "${SBX_GIT_USER_NAME:-$SBX_GIT_USER_EMAIL}"
  git config --global user.email "$SBX_GIT_USER_EMAIL"
fi
