#!/usr/bin/env bash
# Exits 0 when the processes were started with SBX_START_FINGERPRINT: the recipe, setup and env as
# they are now. After a resume whose pause kept them, anything else needs setup again.
: "${SBX_START_FINGERPRINT:?}"
[ "$(cat "$HOME/.sbx/started" 2> /dev/null)" = "$SBX_START_FINGERPRINT" ]
