import { type AgentAccountDetails, type AgentVendorDetails, KeyStatuses } from "@sbx/contract";

type AgentAccountStatus = {
  readonly tone: "success" | "progress" | "danger" | "idle";
  /** The row's short state, at its end. */
  readonly state: string;
  /** The row's second line: what it is doing, or what is wrong and what to do. */
  readonly detail: string | null;
};

export const agentAccountStatusOf = (
  agentVendorDetails: AgentVendorDetails,
  agentAccountDetails: AgentAccountDetails | null,
): AgentAccountStatus => {
  if (agentAccountDetails === null) {
    return {
      tone: "idle",
      state: "",
      detail: null,
    };
  }
  const keyLabel = agentVendorDetails.keyLabel.toLowerCase();
  switch (agentAccountDetails.keyStatus) {
    case KeyStatuses.Accepted:
      return {
        tone: "success",
        state: "Connected",
        detail: null,
      };
    case KeyStatuses.Rejected:
      return {
        tone: "danger",
        state: "Refused",
        detail: `${agentVendorDetails.name} rejected the ${keyLabel}. Delete it and add it again.`,
      };
    case KeyStatuses.Unchecked:
      if (agentAccountDetails.controllerProblem !== null) {
        return {
          tone: "danger",
          state: "Not connected",
          detail: agentAccountDetails.controllerProblem,
        };
      }
      return {
        tone: "progress",
        state: "Starting",
        detail: null,
      };
  }
};
