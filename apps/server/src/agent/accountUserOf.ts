import {
  AGENT_ACCOUNT_OWNERS,
  AgentAccountOwners,
  type AgentVendorId,
  allows,
  RoleNotAllowed,
  roleRefusalOf,
} from "@sbx/contract";
import * as Effect from "effect/Effect";

import type { ActingMember } from "../sandbox/SandboxStore.ts";

/**
 * The member whose account at the vendor it is, the acting one; none for a vendor whose
 * accounts are the organization's, which only admins add and remove.
 */
export const accountUserOf = Effect.fnUntraced(function* (
  agentVendorId: AgentVendorId,
  actingMember: ActingMember,
) {
  if (AGENT_ACCOUNT_OWNERS[agentVendorId] === AgentAccountOwners.Member) {
    return actingMember.userId;
  }
  if (!allows(actingMember.role, "manageTeamAgents")) {
    return yield* new RoleNotAllowed({
      message: roleRefusalOf("manageTeamAgents"),
      action: "manageTeamAgents",
    });
  }
  return null;
});
