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
