import { AgentVendorId } from "@sbx/contract";

import { agentRunnerOf } from "../../agent/runner/agentRunnerOf.ts";

const AGENT_COMMAND_MARKERS = AgentVendorId.literals.map(
  (agentVendorId) => agentRunnerOf(agentVendorId).agentCommandMarker,
);

/**
 * The hook the VM's shells source: `noticeScript` (`application-notice.sh`) after a line that says
 * whether an agent runs the command, from the variables the vendors set in their agents' commands.
 * Not only sbx's runner starts an agent: a person's own harness over SSH does too.
 */
export const applicationNoticeHookOf = (noticeScript: string) => {
  const markerValues = AGENT_COMMAND_MARKERS.map((marker) => `\${${marker}:-}`).join("");
  return `__sbx_agent_command="${markerValues}"\n${noticeScript}`;
};
