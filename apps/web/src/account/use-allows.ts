import { allows, type OrganizationAction, rolesThatMay, whoMay } from "@sbx/contract";

import { useCurrentAccount } from "./use-current-account.ts";

/**
 * Whether the person's role in the current organization allows the action, and who may when it
 * doesn't. The server refuses it either way; this only hides or explains the control.
 */
export const useAllows = (organizationAction: OrganizationAction) => {
  const currentAccount = useCurrentAccount();
  const role = currentAccount.data?.role;
  return {
    allowed: role !== undefined && allows(role, organizationAction),
    whoMay: whoMay(organizationAction),
    /** For a single control: "Only admins and owners can change this." */
    whoMayChangeThis: `${rolesThatMay(organizationAction)} can change this.`,
  };
};
