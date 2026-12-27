import * as Context from "effect/Context";
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import * as Schema from "effect/Schema";

import { OrganizationNotFound, Unauthorized } from "./errors.ts";
import { Plan } from "../billing/fields.ts";
import { OrganizationId, UserId } from "../ids.ts";
import { RoleNotAllowed } from "../organization/errors.ts";
import { OrganizationRole } from "../organization/roles.ts";

export class CurrentUser extends Context.Service<
  CurrentUser,
  {
    readonly userId: UserId;
    readonly name: string;
    readonly email: string;
    readonly organizationId: OrganizationId;
    readonly role: OrganizationRole;
  }
>()("@sbx/contract/account/CurrentUser") {}

export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentUser }
>()("@sbx/contract/account/Authentication", {
  error: [Unauthorized, RoleNotAllowed],
}) {}

export const OrganizationSummary = Schema.Struct({
  id: OrganizationId,
  name: Schema.String,
  personal: Schema.Boolean,
  plan: Plan,
});
export type OrganizationSummary = typeof OrganizationSummary.Type;

export const Me = Schema.Struct({
  user: Schema.Struct({ id: UserId, name: Schema.String, email: Schema.String }),
  currentOrganization: OrganizationSummary,
  role: OrganizationRole,
  organizations: Schema.Array(OrganizationSummary),
});
export type Me = typeof Me.Type;

export class AccountApi extends HttpApiGroup.make("account")
  .add(HttpApiEndpoint.get("me", "/me", { success: Me, error: OrganizationNotFound }))
  .middleware(Authentication)
  .prefix("/api/accounts") {}
