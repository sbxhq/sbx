import * as Context from "effect/Context";
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import * as Schema from "effect/Schema";

import { OrganizationNotFound, Unauthorized } from "./errors.ts";
import { OrganizationId, UserId } from "../ids.ts";

export class CurrentUser extends Context.Service<
  CurrentUser,
  {
    readonly userId: UserId;
    readonly name: string;
    readonly email: string;
    readonly organizationId: OrganizationId;
  }
>()("@sbx/contract/account/CurrentUser") {}

export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentUser }
>()("@sbx/contract/account/Authentication", { error: Unauthorized }) {}

export const OrganizationSummary = Schema.Struct({
  id: OrganizationId,
  name: Schema.String,
  personal: Schema.Boolean,
});
export type OrganizationSummary = typeof OrganizationSummary.Type;

export const Me = Schema.Struct({
  user: Schema.Struct({ id: UserId, name: Schema.String, email: Schema.String }),
  currentOrganization: OrganizationSummary,
  organizations: Schema.Array(OrganizationSummary),
});
export type Me = typeof Me.Type;

export class AccountApi extends HttpApiGroup.make("account")
  .add(HttpApiEndpoint.get("me", "/me", { success: Me, error: OrganizationNotFound }))
  .middleware(Authentication)
  .prefix("/api/accounts") {}
