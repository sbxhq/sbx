# shellcheck shell=sh
# Sourced by every shell in the VM before a command: bash through BASH_ENV (the runner's and SSH's)
# and /etc/bash.bashrc, zsh through /etc/zsh/zshenv. It tells an agent what sbx did with the app,
# on stderr, once per notice: sbx writes the notice's id on its first line, and the last id shown is
# kept in ~/.sbx (in __sbx_notice_seen_file when the sourcing shell sets it, as the agent's runner
# does). An agent's commands (__sbx_agent_command, which applicationNoticeHookOf.ts sets above this)
# keep their own, or a person's shell or a harness's own would use the notice up where no agent reads
# it. Kept POSIX for zsh, quiet and to one read when there is nothing new.
if [ -r /var/lib/sbx/application/notice ]; then
  if [ -n "${__sbx_agent_command:-}" ]; then
    __sbx_notice_seen_file="${__sbx_notice_seen_file:-$HOME/.sbx/agent-notice-seen}"
  else
    __sbx_notice_seen_file="${__sbx_notice_seen_file:-$HOME/.sbx/application-notice-seen}"
  fi
  IFS= read -r __sbx_notice_id < /var/lib/sbx/application/notice || __sbx_notice_id=
  __sbx_notice_seen=
  if [ -r "$__sbx_notice_seen_file" ]; then
    IFS= read -r __sbx_notice_seen < "$__sbx_notice_seen_file" || __sbx_notice_seen=
  fi
  if [ -n "$__sbx_notice_id" ] && [ "$__sbx_notice_id" != "$__sbx_notice_seen" ]; then
    # Marked first, so the shells a command starts don't print it again.
    if { mkdir -p "$HOME/.sbx" && printf '%s\n' "$__sbx_notice_id" > "$__sbx_notice_seen_file"; } 2> /dev/null; then
      tail -n +2 /var/lib/sbx/application/notice >&2
    fi
  fi
fi
unset __sbx_agent_command __sbx_notice_id __sbx_notice_seen __sbx_notice_seen_file
