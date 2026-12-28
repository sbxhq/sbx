import * as Schema from "effect/Schema";

import { OrganizationAction } from "./roles.ts";

/** The person's role in the organization doesn't allow the action. */
export class RoleNotAllowed extends Schema.TaggedError<RoleNotAllowed>()(
  "RoleNotAllowed",
  { message: Schema.String, action: OrganizationAction },
  { httpApiStatus: 403 },
) {}

/** Another organization has the slug already. */
export class OrganizationSlugTaken extends Schema.TaggedError<OrganizationSlugTaken>()(
  "OrganizationSlugTaken",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The person can't leave the team yet: they are its last member, or its only owner. */
export class TeamLeaveRefused extends Schema.TaggedError<TeamLeaveRefused>()(
  "TeamLeaveRefused",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The team can't be deleted yet: someone else is in it, or its plan is still paid for. */
export class TeamDeletionRefused extends Schema.TaggedError<TeamDeletionRefused>()(
  "TeamDeletionRefused",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** Ownership can only pass to someone else in the team. */
export class MemberRemovalRefused extends Schema.TaggedError<MemberRemovalRefused>()(
  "MemberRemovalRefused",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

export class OwnershipTransferRefused extends Schema.TaggedError<OwnershipTransferRefused>()(
  "OwnershipTransferRefused",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}
