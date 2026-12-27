import { actsOn, letsIn, type SandboxDetails } from "@sbx/contract";

import { useCurrentAccount } from "../account/use-current-account.ts";
import { useAgentVendors } from "../agents/use-agent-vendors.ts";
import { useMembers } from "../people/use-members.ts";

/**
 * What you may do with sandboxes, read once for a whole list: act on one (yours, a pull request's,
 * or anyone's for an admin), get into it (only its creator, or everyone for a pull request's), who
 * started it, and its kind.
 */
export const useSandboxAccessOf = () => {
  const currentAccount = useCurrentAccount();
  const members = useMembers(currentAccount.data?.currentOrganization.id);
  const agentVendors = useAgentVendors();
  const userId = currentAccount.data?.user.id;
  return (sandboxDetails: SandboxDetails) => {
    let creatorName: string | null = null;
    if (sandboxDetails.createdByUserId !== null && sandboxDetails.createdByUserId === userId) {
      creatorName = "You";
    }
    if (creatorName === null && sandboxDetails.createdByUserId !== null) {
      creatorName =
        members.data?.members.find((member) => member.userId === sandboxDetails.createdByUserId)
          ?.user.name ?? null;
    }
    let startedBy = creatorName ?? "Someone";
    if (sandboxDetails.pullRequestNumber !== null) startedBy = "GitHub";
    // What kind of sandbox it is, when a person didn't start it by hand: an agent's or a preview.
    let kind: string | null =
      agentVendors.data?.find((vendor) => vendor.id === sandboxDetails.agentVendorId)?.name ?? null;
    if (sandboxDetails.pullRequestNumber !== null) {
      kind = `Pull request #${sandboxDetails.pullRequestNumber}`;
    }
    return {
      // The server decides anyway; until the account loads, offer what it most likely allows.
      actsOnIt:
        currentAccount.data === undefined ||
        actsOn(sandboxDetails, currentAccount.data.user.id, currentAccount.data.role),
      letsYouIn: userId === undefined || letsIn(sandboxDetails, userId),
      creatorName,
      startedBy,
      kind,
    };
  };
};

export type SandboxAccess = ReturnType<ReturnType<typeof useSandboxAccessOf>>;

/** One sandbox's access, for its own page. */
export const useSandboxAccess = (sandboxDetails: SandboxDetails) =>
  useSandboxAccessOf()(sandboxDetails);
