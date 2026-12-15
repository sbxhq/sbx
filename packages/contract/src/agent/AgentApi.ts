import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { AgentAccountId, RepositoryId } from "../ids.ts";
import { ApiKey, KeyStatus } from "../key/fields.ts";
import {
  AgentAccountAlreadyAdded,
  AgentAccountKeyRejected,
  AgentAccountNotFound,
} from "./errors.ts";
import { AgentVendorId } from "./fields.ts";

/** A coding agent whose runner can hand sbx work, and where a person gets its key. */
export const AgentVendorDetails = Schema.Struct({
  id: AgentVendorId,
  name: Schema.String,
  /** What the vendor calls the key a person pastes into sbx. */
  keyLabel: Schema.String,
  /** Where at the vendor a person makes that key, in a sentence, and the page that does it. */
  keyHelp: Schema.String,
  keyUrl: Schema.String,
  /** What the vendor calls the types a person picks a session's machine by. */
  sessionTypeLabel: Schema.String,
  /** Where at the vendor a person adds sbx's session types, in a sentence. */
  sessionTypeHelp: Schema.String,
});
export type AgentVendorDetails = typeof AgentVendorDetails.Type;

/** A type a session can have at the vendor: it names the repository whose sandbox the session gets. */
export const AgentSessionType = Schema.Struct({
  name: Schema.String,
  repositoryId: RepositoryId,
  /** `owner/name` on GitHub. */
  repositoryFullName: Schema.String,
});
export type AgentSessionType = typeof AgentSessionType.Type;

/** One of the person's own agent accounts; its key is never sent back. */
export const AgentAccountDetails = Schema.Struct({
  id: AgentAccountId,
  vendorId: AgentVendorId,
  vendorName: Schema.String,
  /** Accepted while its controller is connected, rejected once the vendor refused the key. */
  keyStatus: KeyStatus,
  /** Why its controller isn't connected, as it last said; null while connected or not yet reported. */
  controllerProblem: Schema.NullOr(Schema.String),
  /** When the controllers container last reported this account's controller. */
  reportedAt: Schema.NullOr(Schema.Date),
  /** One per repository of the organization, to add at the vendor; a session of another is refused. */
  sessionTypes: Schema.Array(AgentSessionType),
  createdAt: Schema.Date,
});
export type AgentAccountDetails = typeof AgentAccountDetails.Type;

export const AddAgentAccount = Schema.Struct({
  vendorId: AgentVendorId,
  key: Schema.RedactedFromValue(ApiKey),
});
export type AddAgentAccount = typeof AddAgentAccount.Type;

/** A person's own accounts at coding agents, in the current organization. */
export class AgentApi extends HttpApiGroup.make("agent")
  .add(
    HttpApiEndpoint.get("agentVendors", "/vendors", { success: Schema.Array(AgentVendorDetails) }),
    HttpApiEndpoint.get("agentAccounts", "/", { success: Schema.Array(AgentAccountDetails) }),
    HttpApiEndpoint.post("addAgentAccount", "/", {
      payload: AddAgentAccount,
      success: AgentAccountDetails,
      error: [AgentAccountAlreadyAdded, AgentAccountKeyRejected],
    }),
    HttpApiEndpoint.delete("removeAgentAccount", "/:agentAccountId", {
      params: { agentAccountId: AgentAccountId },
      error: AgentAccountNotFound,
    }),
  )
  .middleware(Authentication)
  .prefix("/api/agent-accounts") {}
