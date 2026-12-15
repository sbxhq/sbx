import { type AgentAccountDetails, type AgentVendorDetails, KeyStatuses } from "@sbx/contract";

export interface AgentAccountStatus {
  readonly label: string;
  /** What is wrong and what to do about it; null while it works or is starting. */
  readonly problem: { readonly title: string; readonly description: string } | null;
}

export const agentAccountStatusOf = (
  agentVendorDetails: AgentVendorDetails,
  agentAccountDetails: AgentAccountDetails | null,
): AgentAccountStatus => {
  if (agentAccountDetails === null) return { label: "Not added", problem: null };
  const keyLabel = agentVendorDetails.keyLabel.toLowerCase();
  switch (agentAccountDetails.keyStatus) {
    case KeyStatuses.Accepted:
      return { label: "Connected", problem: null };
    case KeyStatuses.Rejected:
      return {
        label: "Refused",
        problem: {
          title: `${agentVendorDetails.name} refused the ${keyLabel}`,
          description: `Remove the account, then add it with a new ${keyLabel}.`,
        },
      };
    case KeyStatuses.Unchecked:
      if (agentAccountDetails.controllerProblem !== null) {
        return {
          label: "Not connected",
          problem: {
            title: `${agentVendorDetails.name}'s runner isn't connected`,
            description: agentAccountDetails.controllerProblem,
          },
        };
      }
      return { label: "Starting", problem: null };
  }
};
