/**
 * This oracle owns who may leave, delete, hand over or remove from a team, and that a team never
 * loses its last owner: the contract's `leaveRefusalOf`, `teamDeletionRefusalOf`,
 * `ownershipTransferRefusalOf` and `memberRemovalRefusalOf`, with `allows` for the role each needs,
 * which the server checks under its locks and the web app shows on the Danger zone and People.
 *
 * ```ts
 * leaveRefusalOf({ memberRoles: ["owner", "member"], role: "member" })  // → null: a member leaves
 * leaveRefusalOf({ memberRoles: ["owner", "member"], role: "owner" })   // → "You're its only owner. Transfer ownership first."
 * leaveRefusalOf({ memberRoles: ["owner"], role: "owner" })             // → "You're its last member. Delete the team instead."
 * teamDeletionRefusalOf({ memberRoles: ["owner"], role: "owner", renewingPlan: false }) // → null
 * any sequence of leaving, handing over and deleting                    // → the team keeps an owner while anyone is in it
 * leaveRefusalOf({ personal: true, memberRoles: ["owner"], role: "owner" }) // → "Your personal workspace is just you; it can't be left."
 * hand over to another member, as its owner                              // → done; as an admin → RoleNotAllowed (manageOwners)
 * an admin removes an owner                                              // → "Only owners can remove an owner."
 * ```
 *
 * Two owners and a member: may one owner leave? Yes, an owner stays. One owner and a member: may
 * the owner leave? No, though the team keeps a member: an admin or a member can't pay for or
 * delete the team, so the owner hands it over first and leaves as an admin.
 *
 * Three parts decide it. The headcount: whether anyone else stays. The owners: whether one stays
 * once the person goes. The plan: whether a subscription still charges the team (active and not
 * canceled; a trial costs nothing), which only deleting reads.
 *
 * The laws. For every team that has an owner, every member of it and every plan, the member may
 * leave exactly when someone else stays and an owner stays, and may delete the team exactly when
 * they are an owner, the only member, and no plan renews; a refusal says the first rule it breaks,
 * in that order, in the words the Danger zone shows. For every sequence of leave, hand-over and
 * delete requests by a team's members, each done only when these rules let it, the team has an
 * owner after every request while anyone is in it. A personal workspace can be neither left nor
 * deleted, whatever its plan. For every team, every member and every chosen new owner, handing
 * over is done exactly when the member is an owner and the new owner is someone else in the team;
 * for every member removing another, it is done exactly when the remover manages people (an admin
 * or an owner), isn't removing themselves, and is an owner if the removed member is one. Each
 * refusal says the first rule it breaks, in those orders. Decision by Batuhan Cakir (GitHub
 * Batuhan1999), 2026-12-28, recorded in docs/design.md, "Handing over, leaving and deleting a team".
 *
 * The model reads the roles, the person's place and the plan, and writes the rules as that section
 * states them, not as `teamExit.ts` orders its branches. The first two laws enumerate every team of
 * up to four members with at least one owner, with every member as the person and every kind of
 * plan. The third generates teams and up to eight requests, and applies what a request does when
 * it is allowed (leaving or deleting takes the member out, handing over makes the new owner an
 * owner and the old one an admin) as `Organization.ts` writes it; the request is decided by the
 * real rules, and `allows(role, "manageOwners")` for who may hand over.
 *
 * Handing over and removing are enumerated over the same teams, with every other member, the
 * person themselves and someone outside the team as the one handed to or removed; the driver asks
 * `allows` for the role first and the rule after, in the order `Organization.ts` asks them.
 *
 * Limits: a personal workspace is judged only as its one person, which is all it holds. A team with no owner
 * can't be reached through these requests, and what its members may do is undecided. That the
 * server asks these rules again with the members' rows locked, so two requests at once can't both
 * pass, is driven against the running server in `e2e/team-exit.test.ts`, not here.
 */
import { OrganizationRole } from "@sbx/contract";
import { differs, type Observation, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";

import { loadOwned } from "./access-fakes.ts";

/** What a rule answered: its refusal, "allowed" for null, and anything else as it is. */
const answerOf = (refusal: string | null | undefined) => {
  if (refusal === null) return "allowed";
  if (refusal === undefined) return "no answer (undefined)";
  return refusal;
};

const ROLES: ReadonlyArray<OrganizationRole> = OrganizationRole.literals;
const PLANS = ["no plan", "renewing", "canceled", "trial"] as const;
type PlanKind = (typeof PLANS)[number];

const WORDS = {
  lastMember: "You're its last member. Delete the team instead.",
  onlyOwner: "You're its only owner. Transfer ownership first.",
  notOwner: "Only owners can delete the team.",
  othersInIt: "Others are still in it. Remove them under People first.",
  planRenews: "Its plan still renews. Cancel it under Plan and billing first.",
} as const;

/** A team, the member who asks, and its plan. The person's role is the first of `memberRoles`. */
type TeamState = {
  readonly memberRoles: ReadonlyArray<OrganizationRole>;
  readonly plan: PlanKind;
};

const subscriptionOf = (planKind: PlanKind) => {
  if (planKind === "no plan") return null;
  if (planKind === "trial") return { status: "trialing", cancelAtPeriodEnd: false };
  return { status: "active", cancelAtPeriodEnd: planKind === "canceled" };
};

/** Every multiset of the other members' roles, up to three of them, each in role order. */
const othersUpTo = (count: number, from = 0): ReadonlyArray<ReadonlyArray<OrganizationRole>> => {
  if (count === 0) return [[]];
  const none: ReadonlyArray<ReadonlyArray<OrganizationRole>> = [[]];
  return none.concat(
    ROLES.slice(from).flatMap((role, offset) =>
      othersUpTo(count - 1, from + offset).map((others) => [role].concat(others)),
    ),
  );
};

const enumerated: ReadonlyArray<TeamState> = ROLES.flatMap((role) =>
  othersUpTo(3).flatMap((others) =>
    PLANS.map((plan) => ({ memberRoles: [role, ...others], plan })),
  ),
).filter((teamState) => teamState.memberRoles.includes("owner"));

const labelOf = (teamState: TeamState) =>
  `${teamState.memberRoles[0]} among [${teamState.memberRoles.slice(1).join(", ")}], ${teamState.plan}`;

/** docs/design.md: an owner stays, and someone else does. */
const leaveOf = (teamState: TeamState) => {
  const [role, ...others] = teamState.memberRoles;
  if (others.length === 0) return WORDS.lastMember;
  if (role === "owner" && !others.includes("owner")) return WORDS.onlyOwner;
  return "allowed";
};

/** docs/design.md: only an owner, alone, with nothing that charges again. */
const deletionOf = (teamState: TeamState) => {
  if (teamState.memberRoles[0] !== "owner") return WORDS.notOwner;
  if (teamState.memberRoles.length > 1) return WORDS.othersInIt;
  if (teamState.plan === "renewing") return WORDS.planRenews;
  return "allowed";
};

const ruleDriver = async (
  teamState: TeamState,
  observe: (checkpoint: string, value: string) => void,
) => {
  const contract = await loadOwned(() => import("@sbx/contract"));
  if ("crashed" in contract) {
    observe("leave", contract.crashed);
    observe("delete", contract.crashed);
    return;
  }
  const teamExit = {
    personal: false,
    memberRoles: teamState.memberRoles,
    role: teamState.memberRoles[0] ?? "member",
    renewingPlan: contract.planRenews(subscriptionOf(teamState.plan)),
  };
  for (const [checkpoint, rule] of [
    ["leave", contract.leaveRefusalOf],
    ["delete", contract.teamDeletionRefusalOf],
  ] as const) {
    try {
      observe(checkpoint, answerOf(rule(teamExit)));
    } catch (error) {
      observe(checkpoint, `crashed: ${String(error)}`);
    }
  }
};

const seenAt = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value ?? null;

const answerTo = (checkpoint: string, value: string) => (trace: ReadonlyArray<Observation>) =>
  trace.map((observation) => {
    if (observation.checkpoint !== checkpoint) return observation;
    return { ...observation, value };
  });

const RULES_OWN = [
  "packages/contract/src/organization/teamExit.ts#leaveRefusalOf",
  "packages/contract/src/organization/teamExit.ts#teamDeletionRefusalOf",
  "packages/contract/src/organization/teamExit.ts#planRenews",
];

const AUTHORITY =
  "Decision by Batuhan Cakir (GitHub Batuhan1999), 2026-12-28: a team always keeps an owner, its last member deletes it instead of leaving, and only that member deletes it, once nothing renews its plan. docs/design.md, 'Handing over, leaving and deleting a team', lists the reasons as the Danger zone shows them; 'Billing' and planRenews's doc comment: a trial costs nothing, a canceled plan ends with its period.";

oracleProperty({
  id: "team-exit/leave",
  owns: RULES_OWN,
  law: {
    statement:
      "For every team that has an owner and every member of it, the member may leave exactly when someone else stays and an owner stays once they go; otherwise the refusal says 'You're its last member. Delete the team instead.' when nobody else is in it, and 'You're its only owner. Transfer ownership first.' when they are its only owner.",
    authority: AUTHORITY,
    limits:
      "A personal workspace is not a team and isn't judged. A team with no owner isn't in the domain: no request here leads to one, and what its members may do is undecided.",
  },
  histories: {
    enumerated,
    states: [
      "the last member",
      "the only owner, with others",
      "one of several owners",
      "an admin or a member, with others",
    ],
  },
  label: labelOf,
  model: (teamState) => ({ leave: leaveOf(teamState) }),
  reached: (teamState) => {
    const [role, ...others] = teamState.memberRoles;
    if (others.length === 0) return ["the last member"];
    if (role !== "owner") return ["an admin or a member, with others"];
    if (others.includes("owner")) return ["one of several owners"];
    return ["the only owner, with others"];
  },
  driver: ruleDriver,
  check: (_teamState, observations, expected) =>
    differs("leave", "leave", seenAt(observations, "leave"), expected.leave) ?? pass,
  calibrations: [
    {
      name: "the only owner let go",
      law: "leave",
      history: { enumerated: "owner among [member], no plan" },
      corrupt: answerTo("leave", "allowed"),
    },
    {
      name: "a second owner kept",
      law: "leave",
      history: { enumerated: "owner among [owner], no plan" },
      corrupt: answerTo("leave", WORDS.onlyOwner),
    },
  ],
});

oracleProperty({
  id: "team-exit/delete",
  owns: RULES_OWN,
  law: {
    statement:
      "For every team that has an owner, every member of it and every plan, the member may delete the team exactly when they are an owner, the only member, and no plan renews (active and not canceled); otherwise the refusal says the first rule broken, in this order: 'Only owners can delete the team.', 'Others are still in it. Remove them under People first.', 'Its plan still renews. Cancel it under Plan and billing first.'",
    authority: AUTHORITY,
    limits:
      "A personal workspace is not a team and isn't judged. What the deletion then does, emptying the team through its job, is the account feature's and driven in e2e/team-exit.test.ts.",
  },
  histories: {
    enumerated,
    states: [
      "an admin or a member",
      "an owner, with others",
      "alone, renewing",
      "alone, on a trial",
      "alone, canceled",
      "alone, no plan",
    ],
  },
  label: labelOf,
  model: (teamState) => ({ deletion: deletionOf(teamState) }),
  reached: (teamState) => {
    if (teamState.memberRoles[0] !== "owner") return ["an admin or a member"];
    if (teamState.memberRoles.length > 1) return ["an owner, with others"];
    if (teamState.plan === "trial") return ["alone, on a trial"];
    return [`alone, ${teamState.plan}`];
  },
  driver: ruleDriver,
  check: (_teamState, observations, expected) =>
    differs("delete", "delete", seenAt(observations, "delete"), expected.deletion) ?? pass,
  calibrations: [
    {
      name: "a renewing plan deleted",
      law: "delete",
      history: { enumerated: "owner among [], renewing" },
      corrupt: answerTo("delete", "allowed"),
    },
    {
      name: "a member told about the others first",
      law: "delete",
      history: { enumerated: "member among [owner], no plan" },
      corrupt: answerTo("delete", WORDS.othersInIt),
    },
  ],
});

/**
 * Requests in order. `by` and `to` pick among the members in the team when the request is made,
 * by position; `to` one past the last is someone outside the team.
 */
type Request = {
  readonly kind: "leave" | "transfer" | "delete";
  readonly by: number;
  readonly to: number;
};

/** The first member is an owner, so every team starts with one. */
type Sequence = {
  readonly others: ReadonlyArray<OrganizationRole>;
  readonly requests: ReadonlyArray<Request>;
};

const sequenceArbitrary: fc.Arbitrary<Sequence> = fc.record({
  others: fc.array(fc.constantFrom(...ROLES), { maxLength: 3 }),
  requests: fc.array(
    fc.record({
      kind: fc.constantFrom("leave" as const, "transfer" as const, "delete" as const),
      by: fc.nat({ max: 3 }),
      to: fc.nat({ max: 4 }),
    }),
    { maxLength: 8 },
  ),
});

type Member = { readonly id: number; readonly role: OrganizationRole };

/** After each request: whether it was done, and the members then. */
type Step = { readonly done: boolean; readonly roles: ReadonlyArray<OrganizationRole> };

const sequenceDriver = async (
  sequence: Sequence,
  observe: (checkpoint: string, value: Step | string) => void,
) => {
  const contract = await loadOwned(() => import("@sbx/contract"));
  if ("crashed" in contract) {
    observe("step 0", contract.crashed);
    return;
  }
  let members: ReadonlyArray<Member> = [
    { id: 0, role: "owner" },
    ...sequence.others.map((role, index) => ({ id: index + 1, role })),
  ];
  for (const [index, request] of sequence.requests.entries()) {
    const checkpoint = `step ${index}`;
    if (members.length === 0) {
      observe(checkpoint, { done: false, roles: [] });
      continue;
    }
    const asking = members[request.by % members.length];
    if (asking === undefined) continue;
    const teamExit = {
      personal: false,
      memberRoles: members.map((member) => member.role),
      role: asking.role,
      renewingPlan: false,
    };
    try {
      let done = false;
      if (request.kind === "leave" && contract.leaveRefusalOf(teamExit) === null) {
        members = members.filter((member) => member.id !== asking.id);
        done = true;
      }
      if (request.kind === "delete" && contract.teamDeletionRefusalOf(teamExit) === null) {
        members = [];
        done = true;
      }
      if (request.kind === "transfer" && contract.allows(asking.role, "manageOwners")) {
        const newOwner = members[request.to % (members.length + 1)];
        const refusal = contract.ownershipTransferRefusalOf({
          self: newOwner?.id === asking.id,
          newOwnerInTeam: newOwner !== undefined,
        });
        if (refusal === null && newOwner !== undefined) {
          members = members.map((member) => {
            if (member.id === newOwner.id) return { ...member, role: "owner" };
            if (member.id === asking.id) return { ...member, role: "admin" };
            return member;
          });
          done = true;
        }
      }
      observe(checkpoint, { done, roles: members.map((member) => member.role) });
    } catch (error) {
      observe(checkpoint, `crashed: ${String(error)}`);
      return;
    }
  }
};

const isStep = (value: unknown): value is Step =>
  typeof value === "object" && value !== null && "roles" in value && "done" in value;

/** What the trace shows happened, for reach. */
const happened = (sequence: Sequence, trace: ReadonlyArray<Observation>) => {
  const states: Array<string> = [];
  for (const [index, request] of sequence.requests.entries()) {
    const step = seenAt(trace, `step ${index}`);
    if (!isStep(step)) continue;
    if (request.kind === "leave" && !step.done && step.roles.length > 1) {
      states.push("the only owner refused leaving");
    }
    if (request.kind === "transfer" && step.done) states.push("handed over");
    if (request.kind === "leave" && step.done && step.roles.includes("owner")) {
      states.push("left, an owner stays");
    }
    if (request.kind === "delete" && step.done) states.push("the last member deleted it");
  }
  return states;
};

oracleProperty({
  id: "team-exit/always-an-owner",
  owns: [
    ...RULES_OWN,
    "packages/contract/src/organization/teamExit.ts#ownershipTransferRefusalOf",
    "packages/contract/src/organization/roles.ts#allows",
  ],
  law: {
    statement:
      "For every team that starts with an owner and every sequence of leave, hand-over and delete requests by its members, each done only when the rules allow it, the team has an owner after every request while anyone is in it.",
    authority: AUTHORITY,
    limits:
      "What a request does once allowed (a member out, or the new owner an owner and the old one an admin) is applied here as Organization.ts writes it; the writes themselves, and two requests at once under the members' locks, are driven in e2e/team-exit.test.ts. Removing someone under People isn't among the requests.",
  },
  histories: {
    arbitrary: sequenceArbitrary,
    states: [
      "the only owner refused leaving",
      "handed over",
      "left, an owner stays",
      "the last member deleted it",
    ],
    runs: 100,
    fixedSeeds: [1],
    constructed: [
      {
        name: "the only owner tries to leave",
        enters: ["the only owner refused leaving"],
        build: (): Sequence => ({
          others: ["member"],
          requests: [{ kind: "leave", by: 0, to: 0 }],
        }),
      },
      {
        name: "an owner hands over, then leaves",
        enters: ["handed over", "left, an owner stays"],
        build: (): Sequence => ({
          others: ["member"],
          requests: [
            { kind: "transfer", by: 0, to: 1 },
            { kind: "leave", by: 0, to: 0 },
          ],
        }),
      },
      {
        name: "the last member deletes it",
        enters: ["the last member deleted it"],
        build: (): Sequence => ({ others: [], requests: [{ kind: "delete", by: 0, to: 0 }] }),
      },
    ],
  },
  label: (sequence) =>
    `[owner, ${sequence.others.join(", ")}] ${sequence.requests.map((request) => `${request.kind}:${request.by}>${request.to}`).join(" ")}`,
  model: (sequence) => ({
    steps: sequence.requests.length,
  }),
  reached: (sequence, trace) => happened(sequence, trace),
  driver: sequenceDriver,
  check: (_sequence, observations, expected) => {
    for (let index = 0; index < expected.steps; index += 1) {
      const step = seenAt(observations, `step ${index}`);
      if (!isStep(step)) {
        return differs(`step ${index}`, "owner", step, "the members after the request") ?? pass;
      }
      if (step.roles.length > 0 && !step.roles.includes("owner")) {
        return differs(`step ${index}`, "owner", step.roles, "an owner among the members") ?? pass;
      }
    }
    return pass;
  },
  calibrations: [
    {
      name: "the owner left with a member still in it",
      law: "owner",
      history: { constructed: "the only owner tries to leave" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (observation.checkpoint !== "step 0") return observation;
          return { ...observation, value: { done: true, roles: ["member"] } };
        }),
    },
  ],
});

/** A personal workspace: its one person, on any plan. */
const personalStates: ReadonlyArray<TeamState> = PLANS.map((plan) => ({
  memberRoles: ["owner"],
  plan,
}));

oracleProperty({
  id: "team-exit/personal",
  owns: RULES_OWN,
  law: {
    statement:
      "For every personal workspace and every plan, leaving it is refused with 'Your personal workspace is just you; it can't be left.' and deleting it with 'A personal workspace goes only with its account.'",
    authority: `${AUTHORITY} docs/design.md, 'Deleting an account': a personal organization goes only with its account.`,
    limits: "A personal workspace holds only its person, so no other member is tried.",
  },
  histories: {
    enumerated: personalStates,
    states: ["a personal workspace"],
  },
  label: (teamState) => `personal, ${teamState.plan}`,
  model: () => ({
    leave: "Your personal workspace is just you; it can't be left.",
    deletion: "A personal workspace goes only with its account.",
  }),
  reached: () => ["a personal workspace"],
  driver: async (teamState, observe) => {
    const contract = await loadOwned(() => import("@sbx/contract"));
    if ("crashed" in contract) {
      observe("leave", contract.crashed);
      return;
    }
    const teamExit = {
      personal: true,
      memberRoles: teamState.memberRoles,
      role: "owner" as const,
      renewingPlan: contract.planRenews(subscriptionOf(teamState.plan)),
    };
    observe("leave", answerOf(contract.leaveRefusalOf(teamExit)));
    observe("delete", answerOf(contract.teamDeletionRefusalOf(teamExit)));
  },
  check: (_teamState, observations, expected) =>
    differs("leave", "personal", seenAt(observations, "leave"), expected.leave) ??
    differs("delete", "personal", seenAt(observations, "delete"), expected.deletion) ??
    pass,
  calibrations: [
    {
      name: "a personal workspace left as its last member",
      law: "personal",
      history: { enumerated: "personal, no plan" },
      corrupt: answerTo("leave", WORDS.lastMember),
    },
  ],
});

/** The one handed the team or removed: the person, another member by position, or a stranger. */
type Target = "themselves" | "outside" | number;

type TargetedState = TeamState & { readonly target: Target };

const targetsOf = (teamState: TeamState): ReadonlyArray<Target> => {
  const others: ReadonlyArray<Target> = teamState.memberRoles
    .slice(1)
    .map((_role, index) => index + 1);
  return others.concat(["themselves", "outside"]);
};

const targetedStates: ReadonlyArray<TargetedState> = enumerated.flatMap((teamState) => {
  if (teamState.plan !== "no plan") return [];
  return targetsOf(teamState).map((target) => Object.assign({ target }, teamState));
});

const targetLabelOf = (targetedState: TargetedState) => {
  const [role, ...others] = targetedState.memberRoles;
  return `${role} among [${others.join(", ")}] to ${String(targetedState.target)}`;
};

const targetRoleOf = (targetedState: TargetedState) => {
  if (targetedState.target === "outside") return null;
  if (targetedState.target === "themselves") return targetedState.memberRoles[0] ?? null;
  return targetedState.memberRoles[targetedState.target] ?? null;
};

/** docs/design.md: only an owner hands over, to someone else still in the team. */
const handOverOf = (targetedState: TargetedState) => {
  if (targetedState.memberRoles[0] !== "owner") return "RoleNotAllowed: manageOwners";
  if (targetedState.target === "themselves") return "You're its owner already.";
  if (targetedState.target === "outside") return "They aren't in this team any more.";
  return "allowed";
};

/** docs/design.md: those who manage people remove others; only an owner removes an owner. */
const removalOf = (targetedState: TargetedState) => {
  const role = targetedState.memberRoles[0];
  if (role !== "owner" && role !== "admin") return "RoleNotAllowed: managePeople";
  if (targetedState.target === "themselves") {
    return "You can't remove yourself. Leave the team under General.";
  }
  if (targetedState.target === "outside") return "They aren't in this team any more.";
  if (targetRoleOf(targetedState) === "owner" && role !== "owner") {
    return "Only owners can remove an owner.";
  }
  return "allowed";
};

const targetedDriver = async (
  targetedState: TargetedState,
  observe: (checkpoint: string, value: string) => void,
) => {
  const contract = await loadOwned(() => import("@sbx/contract"));
  if ("crashed" in contract) {
    observe("hand over", contract.crashed);
    observe("remove", contract.crashed);
    return;
  }
  const role = targetedState.memberRoles[0] ?? "member";
  const self = targetedState.target === "themselves";
  try {
    if (contract.allows(role, "manageOwners")) {
      observe(
        "hand over",
        answerOf(
          contract.ownershipTransferRefusalOf({
            self,
            newOwnerInTeam: targetedState.target !== "outside",
          }),
        ),
      );
    } else {
      observe("hand over", "RoleNotAllowed: manageOwners");
    }
    if (contract.allows(role, "managePeople")) {
      observe(
        "remove",
        answerOf(
          contract.memberRemovalRefusalOf({ self, removedRole: targetRoleOf(targetedState), role }),
        ),
      );
    } else {
      observe("remove", "RoleNotAllowed: managePeople");
    }
  } catch (error) {
    observe("hand over", `crashed: ${String(error)}`);
  }
};

const targetedStatesOf = (targetedState: TargetedState) => {
  if (targetedState.target === "themselves") return ["to themselves"];
  if (targetedState.target === "outside") return ["to someone outside"];
  const targetRole = targetRoleOf(targetedState);
  if (targetRole === "owner") return [`${targetedState.memberRoles[0]} to an owner`];
  return [`${targetedState.memberRoles[0]} to another member`];
};

const TARGETED_STATES = [
  "to themselves",
  "to someone outside",
  "owner to an owner",
  "admin to an owner",
  "member to an owner",
  "owner to another member",
  "admin to another member",
  "member to another member",
];

oracleProperty({
  id: "team-exit/hand-over",
  owns: [
    "packages/contract/src/organization/teamExit.ts#ownershipTransferRefusalOf",
    "packages/contract/src/organization/roles.ts#allows",
  ],
  law: {
    statement:
      "For every team that has an owner, every member of it and every one they hand it to, the hand-over is done exactly when the member is an owner and the new owner is someone else in the team; otherwise it is refused as RoleNotAllowed for manageOwners when they aren't an owner, then 'You're its owner already.' to themselves, then 'They aren't in this team any more.' to someone outside it.",
    authority: AUTHORITY,
    limits:
      "What a hand-over writes (the new owner an owner, the old one an admin) is driven in e2e/team-exit.test.ts.",
  },
  histories: { enumerated: targetedStates, states: TARGETED_STATES },
  label: targetLabelOf,
  model: (targetedState) => ({ handOver: handOverOf(targetedState) }),
  reached: targetedStatesOf,
  driver: targetedDriver,
  check: (_targetedState, observations, expected) =>
    differs("hand over", "hand over", seenAt(observations, "hand over"), expected.handOver) ?? pass,
  calibrations: [
    {
      name: "an owner hands it to themselves",
      law: "hand over",
      history: { enumerated: "owner among [member] to themselves" },
      corrupt: answerTo("hand over", "allowed"),
    },
  ],
});

oracleProperty({
  id: "team-exit/remove-member",
  owns: [
    "packages/contract/src/organization/teamExit.ts#memberRemovalRefusalOf",
    "packages/contract/src/organization/roles.ts#allows",
  ],
  law: {
    statement:
      "For every team that has an owner, every member of it and every one they remove, the removal is done exactly when the remover is an admin or an owner, isn't removing themselves, and is an owner if the removed member is one; otherwise it is refused as RoleNotAllowed for managePeople, then 'You can't remove yourself. Leave the team under General.', then 'They aren't in this team any more.', then 'Only owners can remove an owner.'",
    authority: `${AUTHORITY} Removing someone takes what leaving takes, and only an owner removes an owner, so an admin never takes the team from its owners (docs/design.md, the same section).`,
    limits:
      "What a removal deletes with the member (their sandboxes and agent accounts in the team) is driven in e2e/team-exit.test.ts.",
  },
  histories: { enumerated: targetedStates, states: TARGETED_STATES },
  label: targetLabelOf,
  model: (targetedState) => ({ removal: removalOf(targetedState) }),
  reached: targetedStatesOf,
  driver: targetedDriver,
  check: (_targetedState, observations, expected) =>
    differs("remove", "remove", seenAt(observations, "remove"), expected.removal) ?? pass,
  calibrations: [
    {
      name: "an admin removes an owner",
      law: "remove",
      history: { enumerated: "admin among [owner] to 1" },
      corrupt: answerTo("remove", "allowed"),
    },
  ],
});
