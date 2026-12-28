import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { OrganizationNotFound } from "../account/errors.ts";
import { OrganizationId, UserId } from "../ids.ts";
import {
  MemberRemovalRefused,
  OrganizationSlugTaken,
  OwnershipTransferRefused,
  RoleNotAllowed,
  TeamDeletionRefused,
  TeamLeaveRefused,
} from "./errors.ts";
import { OrganizationSlug } from "./slugs.ts";

export const SlugChange = Schema.Struct({ slug: OrganizationSlug });
export type SlugChange = typeof SlugChange.Type;

/** Who becomes the team's owner; the person handing it over stays on as an admin. */
export const OwnershipTransfer = Schema.Struct({ userId: UserId });
export type OwnershipTransfer = typeof OwnershipTransfer.Type;

/** An organization the person is in, named in the path rather than taken from the request. */
export class OrganizationApi extends HttpApiGroup.make("organization")
  .add(
    HttpApiEndpoint.put("changeSlug", "/:organizationId/slug", {
      params: { organizationId: OrganizationId },
      payload: SlugChange,
      success: SlugChange,
      error: [OrganizationSlugTaken, OrganizationNotFound, RoleNotAllowed],
    }),
  )
  .add(
    HttpApiEndpoint.put("transferOwnership", "/:organizationId/owner", {
      params: { organizationId: OrganizationId },
      payload: OwnershipTransfer,
      error: [OwnershipTransferRefused, OrganizationNotFound, RoleNotAllowed],
    }),
  )
  .add(
    HttpApiEndpoint.delete("removeMember", "/:organizationId/members/:userId", {
      params: { organizationId: OrganizationId, userId: UserId },
      error: [MemberRemovalRefused, OrganizationNotFound, RoleNotAllowed],
    }),
  )
  .add(
    HttpApiEndpoint.post("leaveTeam", "/:organizationId/leave", {
      params: { organizationId: OrganizationId },
      error: [TeamLeaveRefused, OrganizationNotFound],
    }),
  )
  .add(
    HttpApiEndpoint.delete("deleteTeam", "/:organizationId", {
      params: { organizationId: OrganizationId },
      error: [TeamDeletionRefused, OrganizationNotFound],
    }),
  )
  .middleware(Authentication)
  .prefix("/api/organizations") {}
