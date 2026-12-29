import * as Context from "effect/Context";
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import * as Schema from "effect/Schema";

import {
  AccountDeletionLinkInvalid,
  AccountDeletionRefused,
  OrganizationNotFound,
  Unauthorized,
} from "./errors.ts";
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

/**
 * The organization a request is in, by id, when it names one: the web app's tab sends the one its
 * URL names, so two tabs on two organizations each read their own. Without it, the session's.
 */
export const ORGANIZATION_HEADER = "x-sbx-organization";

export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentUser }
>()("@sbx/contract/account/Authentication", {
  error: [Unauthorized, RoleNotAllowed, OrganizationNotFound],
}) {}

export const OrganizationSummary = Schema.Struct({
  id: OrganizationId,
  name: Schema.String,
  /** Its pages' first path part; a string, so a name reserved later still reads. */
  slug: Schema.String,
  personal: Schema.Boolean,
  /** When its first sandbox had its app running, which ends onboarding for good; none before. */
  onboardedAt: Schema.NullOr(Schema.Date),
  plan: Plan,
  /** On Free only until its trial, which is being set up, is recorded. */
  trialStarting: Schema.Boolean,
});
export type OrganizationSummary = typeof OrganizationSummary.Type;

export const Me = Schema.Struct({
  user: Schema.Struct({ id: UserId, name: Schema.String, email: Schema.String }),
  currentOrganization: OrganizationSummary,
  role: OrganizationRole,
  organizations: Schema.Array(OrganizationSummary),
});
export type Me = typeof Me.Type;

/** A team the person is still in, which they leave or delete before their account can go. */
export const TeamToLeave = Schema.Struct({
  id: OrganizationId,
  name: Schema.String,
  slug: Schema.String,
});

/** Whether the account can be deleted now; when it can't, what to do first. */
export const AccountDeletionCheck = Schema.Struct({
  teams: Schema.Array(TeamToLeave),
  refusal: Schema.NullOr(Schema.String),
});
export type AccountDeletionCheck = typeof AccountDeletionCheck.Type;

/** The token from the link Better Auth emailed when the person asked to delete their account. */
export const AccountDeletion = Schema.Struct({ token: Schema.String.check(Schema.isNonEmpty()) });
export type AccountDeletion = typeof AccountDeletion.Type;

export class AccountApi extends HttpApiGroup.make("account")
  .add(HttpApiEndpoint.get("me", "/me", { success: Me, error: OrganizationNotFound }))
  .add(HttpApiEndpoint.get("deletionCheck", "/deletion", { success: AccountDeletionCheck }))
  .add(
    HttpApiEndpoint.post("deleteAccount", "/deletion", {
      payload: AccountDeletion,
      error: [AccountDeletionRefused, AccountDeletionLinkInvalid],
    }),
  )
  .middleware(Authentication)
  .prefix("/api/accounts") {}
