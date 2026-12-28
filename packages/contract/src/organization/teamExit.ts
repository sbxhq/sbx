import type { OrganizationRole } from "./roles.ts";

/**
 * Whether a plan charges again: active and not canceled. A trial costs nothing, and a canceled
 * plan ends with its period.
 */
export const planRenews = (
  subscription: { readonly status: string; readonly cancelAtPeriodEnd: boolean } | null,
) => subscription !== null && subscription.status === "active" && !subscription.cancelAtPeriodEnd;

/** What the rules below read of a team: its members' roles and whether a plan still charges it. */
export type TeamExit = {
  readonly personal: boolean;
  /** Each member's role, the person's own included. */
  readonly memberRoles: ReadonlyArray<OrganizationRole | null>;
  readonly role: OrganizationRole;
  /** A plan that renews: active and not canceled at the end of its period. */
  readonly renewingPlan: boolean;
};

/**
 * Why the person can't leave the team, or null when they can. A team always keeps an owner, and
 * its last member deletes it instead, so no team is left with nobody to pay for or delete it.
 */
export const leaveRefusalOf = (teamExit: TeamExit) => {
  if (teamExit.personal) return "Your personal workspace is just you; it can't be left.";
  if (teamExit.memberRoles.length <= 1) {
    return "You're its last member. Delete the team instead.";
  }
  const owners = teamExit.memberRoles.filter((memberRole) => memberRole === "owner").length;
  if (teamExit.role === "owner" && owners <= 1) {
    return "You're its only owner. Transfer ownership first.";
  }
  return null;
};

/**
 * Why the team can't be deleted, or null when it can: only its last member deletes it, once
 * nothing renews its plan, so deleting decides nothing for anyone else and charges nobody.
 */
export const teamDeletionRefusalOf = (teamExit: TeamExit) => {
  if (teamExit.personal) return "A personal workspace goes only with its account.";
  if (teamExit.role !== "owner") return "Only owners can delete the team.";
  if (teamExit.memberRoles.length > 1) {
    return "Others are still in it. Remove them under People first.";
  }
  if (teamExit.renewingPlan) {
    return "Its plan still renews. Cancel it under Plan and billing first.";
  }
  return null;
};

/**
 * Why a member who manages people can't remove this one, or null when they can: they leave
 * themselves, and only an owner removes an owner, so an admin never takes the team from its owners.
 */
export const memberRemovalRefusalOf = (memberRemoval: {
  readonly self: boolean;
  /** Null when they aren't in the team any more. */
  readonly removedRole: OrganizationRole | null;
  readonly role: OrganizationRole;
}) => {
  if (memberRemoval.self) return "You can't remove yourself. Leave the team under General.";
  if (memberRemoval.removedRole === null) return "They aren't in this team any more.";
  if (memberRemoval.removedRole === "owner" && memberRemoval.role !== "owner") {
    return "Only owners can remove an owner.";
  }
  return null;
};

/**
 * Why the person can't hand the team to this member, or null when they can: only an owner hands it
 * over, to someone else in it, so the team gets an owner as it loses one.
 */
export const ownershipTransferRefusalOf = (ownershipTransfer: {
  readonly self: boolean;
  readonly newOwnerInTeam: boolean;
}) => {
  if (ownershipTransfer.self) return "You're its owner already.";
  if (!ownershipTransfer.newOwnerInTeam) return "They aren't in this team any more.";
  return null;
};
