#!/bin/sh
# Cursor's controller runs this once per claim, with the claim in CURSOR_* variables, and kills its
# process group after 60 seconds. sbx-dispatch may wait longer for the session's sandbox, so it runs
# in a session of its own, which the kill doesn't reach; the supervisor still finds it by its
# account in /proc and lets it finish before a restart. Its output goes where this hook's goes,
# which the supervisor reads for the controller's own lines, so each of its lines is marked.
set -eu
# $0 expands in the inner shell, which gets the program as its first argument.
# shellcheck disable=SC2016
setsid -f sh -c '"$0" 2>&1 | sed -u "s/^/sbx-dispatch: /"' "${SBX_DISPATCH_PROGRAM:?}" < /dev/null
