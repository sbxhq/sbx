import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import * as Schema from "effect/Schema";

import { AgentAccountId } from "../ids.ts";
import {
  AgentAccountNotFound,
  AgentSessionNotStarted,
  AgentSessionTypeUnknown,
  ControllersKeyRefused,
} from "./errors.ts";
import { AgentJobOperation, AgentSessionState, AgentVendorId, ControllerReport } from "./fields.ts";

/**
 * Vendor processes can submit their account's jobs, and a container that runs one account's
 * controller can get its key and report on it, without receiving the supervisor key.
 */
export class ControllersAuthentication extends HttpApiMiddleware.Service<ControllersAuthentication>()(
  "@sbx/contract/agent/ControllersAuthentication",
  { error: ControllersKeyRefused },
) {}

export const AgentAccountToRun = Schema.Struct({
  agentAccountId: AgentAccountId,
  vendorId: AgentVendorId,
});
export type AgentAccountToRun = typeof AgentAccountToRun.Type;

export const ControllerReports = Schema.Struct({ reports: Schema.Array(ControllerReport) });

/** A vendor's job for one of its sessions, as `sbx-dispatch` reads it from the vendor. */
export const AgentJob = Schema.Struct({
  operation: AgentJobOperation,
  /** The vendor's id for the session, the same in every job about it. */
  sessionId: Schema.String.check(Schema.isNonEmpty()),
  /** The type the vendor's person picked for the session, which names its repository. */
  sessionType: Schema.NullOr(Schema.String),
  /** A spawn's token, which the vendor issued for this one session's machine. */
  token: Schema.NullOr(Schema.RedactedFromValue(Schema.String)),
  /** The vendor's server, when it isn't the vendor's usual one. */
  vendorUrl: Schema.NullOr(Schema.String),
  /**
   * Whether `sbx-dispatch` asks again for the job it sent, waiting for it to end: a sandbox that
   * failed since is then reported, not restarted once more.
   */
  repeated: Schema.Boolean,
});
export type AgentJob = typeof AgentJob.Type;

/**
 * Where the job's session is, and what the vendor shows of it (a spawn's lines go to its session's
 * setup log). A job that hasn't reached its end yet (`AGENT_JOB_ENDS`) is asked for again.
 */
export const AgentJobOutcome = Schema.Struct({
  state: AgentSessionState,
  message: Schema.String,
});
export type AgentJobOutcome = typeof AgentJobOutcome.Type;

export class AgentRunnerApi extends HttpApiGroup.make("agentRunner")
  .add(
    HttpApiEndpoint.get("agentAccountsToRun", "/", { success: Schema.Array(AgentAccountToRun) }),
    HttpApiEndpoint.post("controllerCredentials", "/:agentAccountId/credentials", {
      params: { agentAccountId: AgentAccountId },
      success: Schema.Struct({
        key: Schema.RedactedFromValue(Schema.String),
        dispatchKey: Schema.RedactedFromValue(Schema.String),
      }),
      error: AgentAccountNotFound,
    }),
    HttpApiEndpoint.post("reportControllers", "/reports", { payload: ControllerReports }),
    HttpApiEndpoint.post("reportAccountControllers", "/:agentAccountId/reports", {
      params: { agentAccountId: AgentAccountId },
      payload: ControllerReports,
      error: ControllersKeyRefused,
    }),
    HttpApiEndpoint.post("runAgentJob", "/:agentAccountId/jobs", {
      params: { agentAccountId: AgentAccountId },
      payload: AgentJob,
      success: AgentJobOutcome,
      error: [AgentAccountNotFound, AgentSessionTypeUnknown, AgentSessionNotStarted],
    }),
  )
  .middleware(ControllersAuthentication)
  .prefix("/api/agent-runners") {}
