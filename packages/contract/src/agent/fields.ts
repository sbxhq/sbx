import * as Schema from "effect/Schema";

import { AgentAccountId } from "../ids.ts";

/** The coding agents whose self-hosted runners hand sbx work. */
export const AgentVendors = {
  Amp: "amp",
} as const;

export const AgentVendorId = Schema.Literals(Object.values(AgentVendors));
export type AgentVendorId = typeof AgentVendorId.Type;

/**
 * What a controller says about its connection to its vendor: connected, refused (the vendor turned
 * the account's key down), or failing for another reason, such as the vendor not answering.
 */
export const ControllerStates = {
  Connected: "connected",
  Refused: "refused",
  Failing: "failing",
} as const;

export const ControllerReport = Schema.Union([
  Schema.Struct({
    agentAccountId: AgentAccountId,
    state: Schema.Literal(ControllerStates.Connected),
  }),
  Schema.Struct({
    agentAccountId: AgentAccountId,
    state: Schema.Literals([ControllerStates.Refused, ControllerStates.Failing]),
    reason: Schema.String,
  }),
]);
export type ControllerReport = typeof ControllerReport.Type;

/** What a vendor's runner asks of the machine it hands a session to. */
export const AgentJobOperations = {
  Spawn: "spawn",
  Pause: "pause",
  Delete: "delete",
} as const;

export const AgentJobOperation = Schema.Literals(Object.values(AgentJobOperations));
export type AgentJobOperation = typeof AgentJobOperation.Type;

/**
 * Where an agent session's machine is, as sbx answers a job about it: on its way to running, with
 * the vendor's runner started; paused; or gone.
 */
export const AgentSessionStates = {
  Starting: "starting",
  Running: "running",
  Pausing: "pausing",
  Paused: "paused",
  Deleting: "deleting",
  Deleted: "deleted",
} as const;

export const AgentSessionState = Schema.Literals(Object.values(AgentSessionStates));
export type AgentSessionState = typeof AgentSessionState.Type;

/** The state each job ends in; until its session is there, `sbx-dispatch` asks again. */
export const AGENT_JOB_ENDS: { readonly [Operation in AgentJobOperation]: AgentSessionState } = {
  [AgentJobOperations.Spawn]: AgentSessionStates.Running,
  [AgentJobOperations.Pause]: AgentSessionStates.Paused,
  [AgentJobOperations.Delete]: AgentSessionStates.Deleted,
};
