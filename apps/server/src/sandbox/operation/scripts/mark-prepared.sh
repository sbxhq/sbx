#!/usr/bin/env bash
# Written once the repository is checked out and its tools installed in the VM, with the
# fingerprint of the recipe it was prepared for in SBX_RECIPE_FINGERPRINT.
set -euo pipefail
: "${SBX_RECIPE_FINGERPRINT:?}"
mkdir -p "$HOME/.sbx"
printf '%s' "$SBX_RECIPE_FINGERPRINT" > "$HOME/.sbx/prepared"
