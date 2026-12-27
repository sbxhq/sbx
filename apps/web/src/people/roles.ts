import { allows, OrganizationRole } from "@sbx/contract";
import { CrownIcon, ShieldIcon, UserIcon, type LucideIcon } from "lucide-react";

export const ROLE_LABELS: Record<OrganizationRole, string> = {
  member: "Member",
  admin: "Admin",
  owner: "Owner",
};

export const ROLE_ICONS: Record<OrganizationRole, LucideIcon> = {
  member: UserIcon,
  admin: ShieldIcon,
  owner: CrownIcon,
};

export const ROLE_DESCRIPTIONS: Record<OrganizationRole, string> = {
  member: "Works on repositories and their own sandboxes.",
  admin: "Also invites people and manages providers, services and repository settings.",
  owner: "Everything, billing and other owners too.",
};

/** The roles someone with this role may give: owners give every role, admins all but owner. */
export const assignableRoles = (currentOrganizationRole: OrganizationRole) =>
  OrganizationRole.literals.filter(
    (organizationRole) =>
      organizationRole !== "owner" || allows(currentOrganizationRole, "manageOwners"),
  );
