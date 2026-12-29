import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { PlanFeatureNotIncluded } from "../billing/errors.ts";
import { AgentAccountId, AgentLinkId, RepositoryId } from "../ids.ts";
import { ApiKey, KeyStatus } from "../key/fields.ts";
import {
  AgentAccountAlreadyAdded,
  AgentAccountKeyRejected,
  AgentAccountNotFound,
  AgentLinkNotFound,
} from "./errors.ts";
import { RoleNotAllowed } from "../organization/errors.ts";
import { AgentAccountOwner, AgentVendorId } from "./fields.ts";

/** A type a session can have at the vendor: it names the repository whose sandbox the session gets. */
export const AgentSessionType = Schema.Struct({
  name: Schema.String,
  repositoryId: RepositoryId,
  /** `owner/name` on GitHub. */
  repositoryFullName: Schema.String,
});
export type AgentSessionType = typeof AgentSessionType.Type;

/** A coding agent whose runner can hand sbx work, and where a person gets its key. */
export const AgentVendorDetails = Schema.Struct({
  id: AgentVendorId,
  name: Schema.String,
  /** What the vendor calls the key a person pastes into sbx. */
  keyLabel: Schema.String,
  /** How a person makes that key at the vendor, as the CLI prints it, and the page that does it. */
  keyHelp: Schema.String,
  keyUrl: Schema.String,
  /** What the vendor calls the types a person picks a session's machine by. */
  sessionTypeLabel: Schema.String,
  /** Where at the vendor a person adds sbx's session types, in a sentence. */
  sessionTypeHelp: Schema.String,
  /** Whose its account is: one member's, or the organization's, which only admins add or remove. */
  owner: AgentAccountOwner,
  /**
   * The web app's steps: making the key, with a note on what the step leaves out, if anything;
   * adding a session type to it, null for a vendor that names the repository itself, where nothing
   * is added.
   */
  keyStep: Schema.String,
  keyNote: Schema.NullOr(Schema.String),
  sessionTypeStep: Schema.NullOr(Schema.String),
  /** One per repository of the organization, so a person can add them before connecting. */
  sessionTypes: Schema.Array(AgentSessionType),
});
export type AgentVendorDetails = typeof AgentVendorDetails.Type;

/** One of the person's own agent accounts, or one of the organization's; its key is never sent back. */
export const AgentAccountDetails = Schema.Struct({
  id: AgentAccountId,
  vendorId: AgentVendorId,
  vendorName: Schema.String,
  owner: AgentAccountOwner,
  /** Accepted while its controller is connected, rejected once the vendor refused the key. */
  keyStatus: KeyStatus,
  /** Why its controller isn't connected, as it last said; null while connected or not yet reported. */
  controllerProblem: Schema.NullOr(Schema.String),
  /** When the controllers container last reported this account's controller. */
  reportedAt: Schema.NullOr(Schema.Date),
  /** One per repository of the organization, to add at the vendor; a session of another is refused. */
  sessionTypes: Schema.Array(AgentSessionType),
  /** The vendor's other emails whose sessions run as the person, which they linked from an email. */
  linkedEmails: Schema.Array(Schema.Struct({ id: AgentLinkId, email: Schema.String })),
  createdAt: Schema.Date,
});
export type AgentAccountDetails = typeof AgentAccountDetails.Type;

export const AddAgentAccount = Schema.Struct({
  vendorId: AgentVendorId,
  key: Schema.RedactedFromValue(ApiKey),
});
export type AddAgentAccount = typeof AddAgentAccount.Type;

/** The secret in the link sbx emails to a vendor's email that matches no member. */
export const AgentLinkToken = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
);

export const AgentLinkRequest = Schema.Struct({ token: AgentLinkToken });

/** What a link would do: run this email's sessions at the vendor as the person, in this team. */
export const AgentLinkDetails = Schema.Struct({
  email: Schema.String,
  vendorName: Schema.String,
  organizationName: Schema.String,
});
export type AgentLinkDetails = typeof AgentLinkDetails.Type;

/** The person's own accounts at coding agents in the current organization, and the organization's. */
export class AgentApi extends HttpApiGroup.make("agent")
  .add(
    HttpApiEndpoint.get("agentVendors", "/vendors", { success: Schema.Array(AgentVendorDetails) }),
    HttpApiEndpoint.get("agentAccounts", "/", { success: Schema.Array(AgentAccountDetails) }),
    HttpApiEndpoint.post("addAgentAccount", "/", {
      payload: AddAgentAccount,
      success: AgentAccountDetails,
      error: [
        AgentAccountAlreadyAdded,
        AgentAccountKeyRejected,
        PlanFeatureNotIncluded,
        RoleNotAllowed,
      ],
    }),
    HttpApiEndpoint.delete("removeAgentAccount", "/:agentAccountId", {
      params: { agentAccountId: AgentAccountId },
      error: [AgentAccountNotFound, RoleNotAllowed],
    }),
    // The token goes in the body, not the path, so it stays out of request logs.
    HttpApiEndpoint.post("agentLink", "/links/read", {
      payload: AgentLinkRequest,
      success: AgentLinkDetails,
      error: AgentLinkNotFound,
    }),
    HttpApiEndpoint.post("linkAgentEmail", "/links", {
      payload: AgentLinkRequest,
      success: AgentLinkDetails,
      error: AgentLinkNotFound,
    }),
    HttpApiEndpoint.delete("unlinkAgentEmail", "/links/:agentLinkId", {
      params: { agentLinkId: AgentLinkId },
      error: AgentLinkNotFound,
    }),
  )
  .middleware(Authentication)
  .prefix("/api/agent-accounts") {}
