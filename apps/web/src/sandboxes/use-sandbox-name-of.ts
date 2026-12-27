import type { SandboxDetails } from "@sbx/contract";

import { useAgentVendors } from "../agents/use-agent-vendors.ts";

/**
 * What the app calls a sandbox: its branch, or for an agent's sandbox without a repository, which
 * has none, its agent's.
 */
export const useSandboxNameOf = () => {
  const agentVendors = useAgentVendors();
  return (sandbox: Pick<SandboxDetails, "branch" | "agentVendorId">) => {
    if (sandbox.branch !== null) return sandbox.branch;
    const vendorName = agentVendors.data?.find(
      (vendor) => vendor.id === sandbox.agentVendorId,
    )?.name;
    return `${vendorName ?? "Agent"} sandbox`;
  };
};
