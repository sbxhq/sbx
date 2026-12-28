import type { OrganizationId } from "@sbx/contract";

let viewed: OrganizationId | undefined;

/**
 * The organization this tab shows, which its URL names. Every call of sbx's API names it
 * (`ORGANIZATION_HEADER`), so another tab that opens another organization never changes what this
 * one reads.
 */
export const viewedOrganization = () => viewed;

export const viewOrganization = (organizationId: OrganizationId) => {
  viewed = organizationId;
};
