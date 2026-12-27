import * as Schema from "effect/Schema";

import { AgentAccountId } from "../ids.ts";

/** The coding agents whose self-hosted runners hand sbx work. */
export const AgentVendors = {
  Amp: "amp",
  Claude: "claude",
  Cursor: "cursor",
  Devin: "devin",
} as const;

/** The coding agents a person runs in their own checkout. */
export const LOCAL_CODING_AGENTS = [
  { name: "Claude Code" },
  { name: "Codex" },
  { name: "Cursor" },
  { name: "Amp" },
] as const;

export const AgentVendorId = Schema.Literals(Object.values(AgentVendors));
export type AgentVendorId = typeof AgentVendorId.Type;

/**
 * Whose a vendor's account is in an organization: one member's (a key that is theirs at the
 * vendor), or the whole organization's (a key every member's sessions come through, which an
 * admin adds).
 */
export const AgentAccountOwners = {
  Member: "member",
  Organization: "organization",
} as const;

export const AgentAccountOwner = Schema.Literals(Object.values(AgentAccountOwners));
export type AgentAccountOwner = typeof AgentAccountOwner.Type;

export const AGENT_ACCOUNT_OWNERS: { readonly [Vendor in AgentVendorId]: AgentAccountOwner } = {
  [AgentVendors.Amp]: AgentAccountOwners.Member,
  [AgentVendors.Claude]: AgentAccountOwners.Organization,
  [AgentVendors.Cursor]: AgentAccountOwners.Organization,
  // A session names no person, so it runs as the member whose account sbx claimed it with.
  [AgentVendors.Devin]: AgentAccountOwners.Member,
};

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
