import * as Context from "effect/Context";
import * as Schema from "effect/Schema";

import type { UserId } from "../ids.ts";

/** A person's role in an organization, lowest first. Better Auth stores it on the member's row. */
export const OrganizationRole = Schema.Literals(["member", "admin", "owner"]);
export type OrganizationRole = typeof OrganizationRole.Type;

/**
 * What only some roles may do. Everything else every member may do. Owners pay and can delete the
 * team; admins manage its people and keys and what opens it to outsiders. The design is in
 * `docs/design.md`, "Organization roles".
 */
export const OrganizationAction = Schema.Literals([
  "manageBilling",
  "deleteTeam",
  "renameTeam",
  "changeSlug",
  "managePeople",
  "manageOwners",
  "manageConnections",
  "manageServiceAccounts",
  "manageTeamAgents",
  "manageDeadLetters",
  "manageRepositorySettings",
  "actOnOthersSandboxes",
]);
export type OrganizationAction = typeof OrganizationAction.Type;

const LOWEST_ROLE: Record<OrganizationAction, OrganizationRole> = {
  manageBilling: "owner",
  deleteTeam: "owner",
  // As Better Auth lets owners and admins update an organization.
  renameTeam: "admin",
  changeSlug: "admin",
  managePeople: "admin",
  manageOwners: "owner",
  manageConnections: "admin",
  manageServiceAccounts: "admin",
  manageTeamAgents: "admin",
  manageDeadLetters: "admin",
  manageRepositorySettings: "admin",
  actOnOthersSandboxes: "admin",
};

const RANK: Record<OrganizationRole, number> = { member: 0, admin: 1, owner: 2 };

const isOrganizationRole = Schema.is(OrganizationRole);

/**
 * The role a member's row gives: Better Auth stores several comma-separated, and the highest
 * counts. Null when it names none of ours.
 */
export const roleOf = (storedRole: string): OrganizationRole | null => {
  let highest: OrganizationRole | null = null;
  for (const named of storedRole.split(",")) {
    const trimmed = named.trim();
    if (isOrganizationRole(trimmed) && (highest === null || RANK[trimmed] > RANK[highest])) {
      highest = trimmed;
    }
  }
  return highest;
};

export const allows = (
  organizationRole: OrganizationRole,
  organizationAction: OrganizationAction,
) => RANK[organizationRole] >= RANK[LOWEST_ROLE[organizationAction]];

/**
 * Whether a person acts on a sandbox: pauses, resumes, restarts, deletes it or its resources. Its
 * creator and anyone on a pull request's (no creator) do; on a colleague's, only an admin, so
 * nobody stops a sandbox an agent works in. Getting in is `letsIn`, the same for every role.
 */
export const actsOn = (
  sandbox: { readonly createdByUserId: UserId | null },
  userId: UserId,
  organizationRole: OrganizationRole,
) =>
  sandbox.createdByUserId === null ||
  sandbox.createdByUserId === userId ||
  allows(organizationRole, "actOnOthersSandboxes");

/**
 * The action an endpoint performs, as an endpoint annotation; `Authentication` refuses the request
 * when the person's role doesn't allow it. An endpoint without one is open to every member.
 */
export class RequiredAction extends Context.Service<RequiredAction, OrganizationAction>()(
  "@sbx/contract/organization/RequiredAction",
) {}

const WHO_MAY: Record<OrganizationRole, string> = {
  member: "Every member",
  admin: "Only admins and owners",
  owner: "Only owners",
};

const DOES: Record<OrganizationAction, string> = {
  manageBilling: "manage billing",
  deleteTeam: "delete the team",
  renameTeam: "rename the team",
  changeSlug: "change the organization's slug",
  managePeople: "invite people",
  manageOwners: "manage owners",
  manageConnections: "manage connections",
  manageServiceAccounts: "manage services",
  manageTeamAgents: "manage the team's coding agents",
  manageDeadLetters: "retry or dismiss dead letters",
  manageRepositorySettings: "change repository settings",
  actOnOthersSandboxes: "act on someone else's sandbox",
};

const ASK: Record<OrganizationRole, string> = {
  member: "a member",
  admin: "an admin or owner",
  owner: "an owner",
};

/** "Only admins and owners", the roles that may take the action. */
export const rolesThatMay = (organizationAction: OrganizationAction) =>
  WHO_MAY[LOWEST_ROLE[organizationAction]];

/** "Only admins and owners can manage connections.", where the web app hides the action. */
export const whoMay = (organizationAction: OrganizationAction) =>
  `${rolesThatMay(organizationAction)} can ${DOES[organizationAction]}.`;

/** The refusal's message, which the CLI shows as it is: who to ask, since the action has no place. */
export const roleRefusalOf = (organizationAction: OrganizationAction) =>
  `Your role doesn't allow this. Ask ${ASK[LOWEST_ROLE[organizationAction]]} of this team.`;
