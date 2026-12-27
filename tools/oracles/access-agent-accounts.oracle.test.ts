/**
 * This oracle owns whose a coding agent account is when a member adds or removes one
 * (`accountUserOf`, which `AgentAccount.add` and `AgentAccount.remove` ask first): the acting
 * member's own, or the organization's, which only admins and owners manage.
 *
 * ```ts
 * accountUserOf("amp", { userId: ana, role: "member" })     // → ana: an Amp account is a member's own
 * accountUserOf("devin", { userId: ana, role: "owner" })    // → ana, whatever the role
 * accountUserOf("claude", { userId: ana, role: "admin" })   // → null: the organization's account
 * accountUserOf("cursor", { userId: ana, role: "member" })  // → RoleNotAllowed (manageTeamAgents)
 * ```
 *
 * A member adds a Claude account: should it be theirs, like their Amp account, or the team's? And
 * may an owner add a Devin account for the team? The vendor decides whose an account is; the role
 * decides only whether someone may manage the team's.
 *
 * Two parts decide it. The vendor's owner: Amp's orb provider token and Devin's service user token
 * are one member's, Claude's environment key and Cursor's service account key the organization's.
 * The role: a member, an admin or an owner, of whom admins and owners manage the team's coding
 * agents.
 *
 * The law. For every vendor and every acting member, the account is the acting member's own for a
 * vendor whose accounts are a member's, whatever their role; for a vendor whose accounts are the
 * organization's, it is the organization's (no user) when they are an admin or an owner, and
 * refused as `RoleNotAllowed` for `manageTeamAgents`, with a message, otherwise (AGENTS.md, Coding agents: "A
 * vendor's accounts are one member's (Amp's orb provider token, Devin's service user token) or the
 * organization's (Claude's environment key, Cursor's service account key, user_id null ...) ... only
 * admins (manageTeamAgents) add or remove it"; roles.ts: admins manage the team's keys).
 *
 * The model is the vendor list and the roles as AGENTS.md names them, not the contract's
 * `AGENT_ACCOUNT_OWNERS` or `allows`. Histories are every vendor with every role, enumerated. The
 * driver runs the real `accountUserOf` and observes whose the account is or what refused it.
 *
 * Limits: that `add` and `remove` ask `accountUserOf` before they write, and that `list` shows a
 * member only their own accounts and the organization's, are database queries no history here
 * reaches.
 */
import { type AgentVendorId, AgentVendors, OrganizationRole } from "@sbx/contract";
import { differs, oracleProperty, type Observation, pass } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { endingOf, loadOwned, userIdOf } from "./access-fakes.ts";

const VENDORS: ReadonlyArray<AgentVendorId> = Object.values(AgentVendors);
const ROLES: ReadonlyArray<OrganizationRole> = OrganizationRole.literals;

type AccountRequest = {
  readonly vendor: AgentVendorId;
  readonly role: OrganizationRole;
};

const enumerated: ReadonlyArray<AccountRequest> = VENDORS.flatMap((vendor) =>
  ROLES.map((role) => ({ vendor, role })),
);

/** AGENTS.md, Coding agents: Amp's and Devin's accounts are a member's own. */
const isMembersVendor = (agentVendorId: AgentVendorId) =>
  agentVendorId === AgentVendors.Amp || agentVendorId === AgentVendors.Devin;

const ACTING_USER = userIdOf(1);

const Whose = Schema.Union([
  Schema.Struct({ account: Schema.Literals(["the acting member's", "the organization's"]) }),
  Schema.Struct({ refused: Schema.String, action: Schema.String, explained: Schema.Boolean }),
]);
type Whose = typeof Whose.Type;

const whoseOf = (accountRequest: AccountRequest): Whose => {
  if (isMembersVendor(accountRequest.vendor)) return { account: "the acting member's" };
  if (accountRequest.role === "admin" || accountRequest.role === "owner") {
    return { account: "the organization's" };
  }
  return { refused: "RoleNotAllowed", action: "manageTeamAgents", explained: true };
};

const statesOf = (accountRequest: AccountRequest) => {
  const whose = whoseOf(accountRequest);
  if ("refused" in whose) return ["a member refused the team's account"];
  if (whose.account === "the organization's") return ["the team's account"];
  if (accountRequest.role !== "member") return ["an admin's own account"];
  return ["a member's own account"];
};

const driver = async (
  accountRequest: AccountRequest,
  observe: (
    checkpoint: string,
    value: Whose | { readonly owner: string } | { readonly crashed: string },
  ) => void,
) => {
  const agentAccountModule = await loadOwned(() => import("@sbx/server/agent/accountUserOf"));
  if ("crashed" in agentAccountModule) {
    observe("whose", agentAccountModule);
    return;
  }
  // Suspended, so an accountUserOf that throws instead of failing is a crash the check sees.
  const program = Effect.suspend(() =>
    agentAccountModule.accountUserOf(accountRequest.vendor, {
      userId: ACTING_USER,
      role: accountRequest.role,
    }),
  ).pipe(
    Effect.map((userId): Whose | { readonly crashed: string } => {
      if (userId === null) return { account: "the organization's" };
      if (userId === ACTING_USER) return { account: "the acting member's" };
      return { crashed: `someone else's account: ${userId}` };
    }),
    Effect.catchTag("RoleNotAllowed", (roleNotAllowed) =>
      Effect.succeed({
        refused: roleNotAllowed._tag,
        action: roleNotAllowed.action,
        explained: roleNotAllowed.message !== "",
      }),
    ),
  );
  const contractModule = await loadOwned(() => import("@sbx/contract"));
  if ("crashed" in contractModule) {
    observe("listed owner", contractModule);
  } else {
    // What the vendor list answers (AgentAccount.vendors), and the web app groups vendors by.
    observe("listed owner", {
      owner: contractModule.AGENT_ACCOUNT_OWNERS[accountRequest.vendor] ?? "none",
    });
  }
  const ending = await endingOf(program, Layer.empty);
  if (ending.kind === "succeeded") {
    observe("whose", ending.value);
    return;
  }
  if (ending.kind === "failed") {
    observe("whose", { crashed: `${ending.tag}: ${ending.message}` });
    return;
  }
  observe("whose", { crashed: ending.defect });
};

const seenOf = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value;

/** AGENTS.md, Coding agents: whose a vendor's accounts are, as the vendor list says it. */
const listedOwnerOf = (agentVendorId: AgentVendorId) => {
  if (isMembersVendor(agentVendorId)) return { owner: "member" };
  return { owner: "organization" };
};

oracleProperty({
  id: "access/agent-account-owner",
  owns: [
    "apps/server/src/agent/accountUserOf.ts",
    "packages/contract/src/agent/fields.ts#AGENT_ACCOUNT_OWNERS",
    "packages/contract/src/organization/roles.ts#allows",
  ],
  law: {
    statement:
      "For every vendor and every acting member, the account is the acting member's own for Amp and Devin whatever their role; for Claude and Cursor it is the organization's when they are an admin or an owner, and refused as RoleNotAllowed for manageTeamAgents, with a message saying why, when they are a member; and the vendor list says the same owner: member for Amp and Devin, organization for Claude and Cursor.",
    authority:
      "AGENTS.md, Coding agents ('A vendor's accounts are one member's (Amp's orb provider token, Devin's service user token) or the organization's (Claude's environment key, Cursor's service account key, user_id null, at most one per organization) ... only admins (manageTeamAgents) add or remove it'); roles.ts, OrganizationAction's doc comment ('admins manage its people and keys').",
    limits:
      "add, remove and list reach the database after this decision; that they ask it first, and which accounts list returns, is not driven.",
  },
  histories: {
    enumerated,
    states: [
      "a member's own account",
      "an admin's own account",
      "the team's account",
      "a member refused the team's account",
    ],
  },
  label: (accountRequest) => `${accountRequest.vendor} as ${accountRequest.role}`,
  model: (accountRequest) => ({
    whose: whoseOf(accountRequest),
    listedOwner: listedOwnerOf(accountRequest.vendor),
    states: statesOf(accountRequest),
  }),
  reached: (_accountRequest, _trace, expected) => expected.states,
  driver,
  check: (_accountRequest, observations, expected) => {
    const seen = seenOf(observations, "whose");
    let seenWhose: object = { notAnAnswer: seen ?? null };
    if (Schema.is(Whose)(seen)) seenWhose = seen;
    const listed = seenOf(observations, "listed owner") ?? null;
    return (
      differs("whose", "owner", seenWhose, expected.whose) ??
      differs("listed owner", "listed owner", listed, expected.listedOwner) ??
      pass
    );
  },
  calibrations: [
    {
      name: "a member given the team's Claude account",
      law: "owner",
      history: { enumerated: "claude as member" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (observation.checkpoint !== "whose") return observation;
          return { ...observation, value: { account: "the organization's" } };
        }),
    },
    {
      name: "Claude listed as a member's own",
      law: "listed owner",
      history: { enumerated: "claude as admin" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (observation.checkpoint !== "listed owner") return observation;
          return { ...observation, value: { owner: "member" } };
        }),
    },
  ],
});
