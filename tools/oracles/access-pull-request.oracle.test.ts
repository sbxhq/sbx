/**
 * This oracle owns which commit of a pull request sbx runs, and when a pull request has a sandbox:
 * `PullRequestSandbox.applyPullRequest`, for each `pull_request` event, and
 * `PullRequestSandbox.reconcileRepository`, for the hourly reconcile and a change of setting.
 *
 * ```ts
 * push(member, "c2") → applyPullRequest(pr, { pushedBy: member })     // → sandbox moves to c2 and restarts
 * push(stranger, "c3") → applyPullRequest(pr, { pushedBy: stranger }) // → stays on c2; the comment says why
 * label(member, "preview") → applyPullRequest(pr, { labeledBy: member }) // → moves to c3: the label vouches for the head
 * openFromFork(member) → applyPullRequest(pr, …)                     // → no sandbox, ever
 * close(pr) → applyPullRequest(pr, …)                                 // → its sandbox is deleted
 * ```
 *
 * Anyone who can push to a branch can push to a pull request's branch, and its sandbox runs that
 * code with the repository's services and env. So which commit may a sandbox run when the last push
 * came from someone who isn't a member: the author's, the newest, or the newest a member stood
 * behind? And when the team's plan drops to one without these sandboxes, what happens to the ones
 * already running?
 *
 * Three things decide it. Qualifying: the pull request is open, comes from the repository itself and
 * the setting wants it: `all`, or `labelled` with the `preview` label. The
 * voucher: the linked member who pushed the head (the `synchronize`'s sender, else the newest push of
 * that commit in GitHub's activity for the branch) or who added `preview` while it was the head. The
 * kept head: the commit sbx recorded for the pull request's sandbox, which its checkout follows.
 *
 * The laws. For every history of pushes, labels, opening, closing, settings, plans and reconciles by
 * members and strangers, every head sbx creates a sandbox on or moves one to is one a member vouched
 * for, and a fork's pull request never gets one (docs/design.md, "Pull request sandboxes": "runs a
 * head only once a member vouches for it"; AGENTS.md, Sign-in: "never for a fork"). A pull request
 * gets a sandbox when it qualifies, its head is vouched for and the plan has pull request sandboxes,
 * keeps it while it qualifies, on any plan, and loses it when it closes or stops qualifying, or when
 * a complete listing no longer has it open; a listing GitHub cut short deletes nothing
 * (PullRequestSandbox.ts's doc comments). On a plan without them, a pull request that would get one
 * gets nothing, not even a comment. A vouched new head
 * restarts a running or failed sandbox and is only recorded otherwise; an unvouched one leaves it
 * where it is, and only an event, never the reconcile, comments on why ("any other push leaves it on
 * the head it has, and the comment says why", AGENTS.md).
 *
 * The model replays the history on a plain picture of GitHub (each pull request's state, labels,
 * head and the newest pusher of each commit) and of sbx's sandboxes, and predicts each step's
 * effects from the sentences above. The driver builds the real `PullRequestSandbox` over mocked
 * `SandboxStore`, `Auth`, `GitHubApp`, `BillingPlan`, `Connection` and `PullRequestReport` that hold
 * the same picture and record every create, recorded head, restart, delete and report. Histories mix
 * two pull requests, four GitHub users (two linked members), forks, deleted forks, force-pushes back
 * to an earlier commit, GitHub's activity going away, sandbox state changes and cut-short listings.
 *
 * Limits: a create refused by the plan's running limit, an unconnected repository or an unavailable
 * connection is not generated, nor are `applyAction`'s refusals. The fake store deletes at once,
 * where the real one passes through `deleting`. Comments' wording and what the operation checks out
 * are not observed: `checkoutCommitCommandOf` checks out the recorded head, and the operation's own
 * oracle owns that.
 */
import {
  PREVIEW_LABEL,
  type PullRequestSandboxSetting,
  type SandboxState,
  SandboxStates,
} from "@sbx/contract";
import { Auth } from "@sbx/server/auth/Auth";
import { BillingPlan } from "@sbx/server/billing/BillingPlan";
import { Connection } from "@sbx/server/connection/Connection";
import { GitHubError } from "@sbx/server/github/errors";
import { GitHubApp } from "@sbx/server/github/GitHubApp";
import type { PullRequest } from "@sbx/server/github/fields";
import type { PullRequestRepository } from "@sbx/server/repository/RepositorySync";
import { PullRequestReport } from "@sbx/server/sandbox/PullRequestReport";
import type { PullRequestSandbox } from "@sbx/server/sandbox/PullRequestSandbox";
import { SandboxStore } from "@sbx/server/sandbox/SandboxStore";
import { differs, oracleProperty, type Observation, pass } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as fc from "fast-check";

import {
  connectionIdOf,
  endingOf,
  loadOwned,
  organizationIdOf,
  repositoryIdOf,
  sandboxIdOf,
  storedSandboxOf,
  unusedVerifications,
  userIdOf,
} from "./access-fakes.ts";

const REPOSITORY_GITHUB_ID = 10;
const FORK_GITHUB_ID = 11;
/** GitHub users 1 and 2 linked GitHub to sbx as members; 3 and 4 are strangers to the team. */
const GITHUB_USERS = [1, 2, 3, 4] as const;
type GitHubUser = (typeof GITHUB_USERS)[number];
const isMember = (githubUser: number) => githubUser === 1 || githubUser === 2;
const PULL_REQUESTS = [1, 2] as const;
type PullRequestNumber = (typeof PULL_REQUESTS)[number];
const SETTINGS = ["off", "all", "labelled"] as const;
const ORIGINS = ["repository", "fork", "deleted fork"] as const;
type Origin = (typeof ORIGINS)[number];
const KEPT_STATES: ReadonlyArray<SandboxState> = [
  SandboxStates.Running,
  SandboxStates.Paused,
  SandboxStates.Failed,
  SandboxStates.Creating,
  SandboxStates.Restarting,
  SandboxStates.Pausing,
];

const generatedGitHubUser = fc.oneof(
  { arbitrary: fc.constantFrom<GitHubUser>(1, 2), weight: 1 },
  { arbitrary: fc.constantFrom<GitHubUser>(3, 4), weight: 1 },
);
const generatedPullRequestNumber = fc.constantFrom<PullRequestNumber>(...PULL_REQUESTS);

const generatedStep = fc.oneof(
  {
    arbitrary: fc.record({
      kind: fc.constant("open"),
      pullRequest: generatedPullRequestNumber,
      by: generatedGitHubUser,
      origin: fc.oneof(
        { arbitrary: fc.constant<Origin>("repository"), weight: 4 },
        fc.constantFrom<Origin>(...ORIGINS),
      ),
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("push"),
      pullRequest: generatedPullRequestNumber,
      by: generatedGitHubUser,
      /** Back to an earlier commit of the branch (a force-push), or a new one. */
      backTo: fc.option(fc.integer({ min: 1, max: 6 }), { nil: null }),
    }),
    weight: 5,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("label"),
      pullRequest: generatedPullRequestNumber,
      by: generatedGitHubUser,
      added: fc.boolean(),
      preview: fc.oneof({ arbitrary: fc.constant(true), weight: 3 }, fc.constant(false)),
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("close"),
      pullRequest: generatedPullRequestNumber,
      /** GitHub doesn't redeliver: an event that never arrived leaves only the reconcile to notice. */
      lost: fc.oneof({ arbitrary: fc.constant(false), weight: 4 }, fc.constant(true)),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("setting"),
      setting: fc.constantFrom<PullRequestSandboxSetting>(...SETTINGS),
      githubAnswers: fc.oneof({ arbitrary: fc.constant(true), weight: 2 }, fc.constant(false)),
    }),
    weight: 1,
  },
  { arbitrary: fc.record({ kind: fc.constant("plan"), allows: fc.boolean() }), weight: 1 },
  {
    arbitrary: fc.record({
      kind: fc.constant("reconcile"),
      complete: fc.oneof({ arbitrary: fc.constant(true), weight: 3 }, fc.constant(false)),
      githubAnswers: fc.oneof({ arbitrary: fc.constant(true), weight: 4 }, fc.constant(false)),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("sandbox state"),
      pullRequest: generatedPullRequestNumber,
      state: fc.constantFrom(...KEPT_STATES),
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("activity"), answers: fc.boolean() }),
    weight: 1,
  },
);

const pullRequestHistories = fc.record({
  setting: fc.oneof(
    { arbitrary: fc.constantFrom<PullRequestSandboxSetting>("all", "labelled"), weight: 4 },
    fc.constant<PullRequestSandboxSetting>("off"),
  ),
  steps: fc.array(generatedStep, { minLength: 1, maxLength: 24 }),
});
type PullRequestHistory =
  typeof pullRequestHistories extends fc.Arbitrary<infer History> ? History : never;
type Step = PullRequestHistory["steps"][number];

/** One thing sbx did for a pull request. */
const SbxEffect = Schema.Struct({
  kind: Schema.Literals([
    "create",
    "record head",
    "restart",
    "delete",
    "report not started",
    "report head not followed",
  ]),
  pullRequest: Schema.Literals(PULL_REQUESTS),
  head: Schema.NullOr(Schema.String),
});
type SbxEffect = typeof SbxEffect.Type;

/** GitHub's side, as the model and the fakes both keep it. */
type GitHubPullRequest = {
  open: boolean;
  origin: Origin;
  preview: boolean;
  otherLabel: boolean;
  /** Its branch's commits, oldest first; the head is the last one pushed or force-pushed. */
  commits: Array<string>;
  head: string;
  author: GitHubUser;
};

type World = {
  setting: PullRequestSandboxSetting;
  planAllows: boolean;
  activityAnswers: boolean;
  /** The newest pusher of each commit, as GitHub's activity for the branch lists it. */
  pusherOf: Map<string, GitHubUser>;
  pullRequests: Map<PullRequestNumber, GitHubPullRequest>;
  commitCount: number;
};

type KeptSandbox = {
  state: SandboxState;
  head: string;
};

/** What one step brings sbx, as an event or a reconcile; none for a change only GitHub or sbx sees. */
type Delivered =
  | {
      readonly kind: "event";
      readonly pullRequest: PullRequestNumber;
      readonly labeledBy: number | null;
      readonly pushedBy: number | null;
    }
  | { readonly kind: "reconcile"; readonly complete: boolean; readonly githubAnswers: boolean }
  | { readonly kind: "none" };

const freshWorld = (pullRequestSandboxSetting: PullRequestSandboxSetting): World => ({
  setting: pullRequestSandboxSetting,
  planAllows: true,
  activityAnswers: true,
  pusherOf: new Map(),
  pullRequests: new Map(),
  commitCount: 0,
});

/**
 * Applies a step to GitHub's side and says what reaches sbx: GitHub sends an event for a change to
 * an open pull request; a change of setting reconciles at once.
 */
const advanceGitHub = (world: World, step: Step): Delivered => {
  if (step.kind === "setting") {
    world.setting = step.setting;
    return { kind: "reconcile", complete: true, githubAnswers: step.githubAnswers };
  }
  if (step.kind === "plan") {
    world.planAllows = step.allows;
    return { kind: "none" };
  }
  if (step.kind === "activity") {
    world.activityAnswers = step.answers;
    return { kind: "none" };
  }
  if (step.kind === "reconcile") return step;
  if (step.kind === "sandbox state") return { kind: "none" };
  const existing = world.pullRequests.get(step.pullRequest);
  if (step.kind === "open" && existing !== undefined) {
    if (existing.open) return { kind: "none" };
    existing.open = true;
    return { kind: "event", pullRequest: step.pullRequest, labeledBy: null, pushedBy: null };
  }
  if (step.kind === "open") {
    world.commitCount += 1;
    const head = `c${world.commitCount}`;
    if (step.origin === "repository") world.pusherOf.set(head, step.by);
    world.pullRequests.set(step.pullRequest, {
      open: true,
      origin: step.origin,
      preview: false,
      otherLabel: false,
      commits: [head],
      head,
      author: step.by,
    });
    return { kind: "event", pullRequest: step.pullRequest, labeledBy: null, pushedBy: null };
  }
  if (existing === undefined) return { kind: "none" };
  if (step.kind === "close") {
    if (!existing.open) return { kind: "none" };
    existing.open = false;
    if (step.lost) return { kind: "none" };
    return { kind: "event", pullRequest: step.pullRequest, labeledBy: null, pushedBy: null };
  }
  if (step.kind === "push") {
    let head = existing.commits[(step.backTo ?? 0) - 1];
    if (head === undefined) {
      world.commitCount += 1;
      head = `c${world.commitCount}`;
      existing.commits.push(head);
    }
    existing.head = head;
    // A fork's pushes are in the fork's activity, which sbx doesn't read.
    if (existing.origin === "repository") world.pusherOf.set(head, step.by);
    if (!existing.open) return { kind: "none" };
    return { kind: "event", pullRequest: step.pullRequest, labeledBy: null, pushedBy: step.by };
  }
  let had = existing.otherLabel;
  if (step.preview) had = existing.preview;
  if (had === step.added || !existing.open) {
    if (step.preview) existing.preview = step.added;
    else existing.otherLabel = step.added;
    return { kind: "none" };
  }
  if (step.preview) existing.preview = step.added;
  else existing.otherLabel = step.added;
  let labeledBy: number | null = null;
  if (step.added && step.preview) labeledBy = step.by;
  return { kind: "event", pullRequest: step.pullRequest, labeledBy, pushedBy: null };
};

/** The pull request as GitHub's API and its events describe it. */
const pullRequestOf = (
  pullRequestNumber: PullRequestNumber,
  gitHubPullRequest: GitHubPullRequest,
): PullRequest => {
  const number = pullRequestNumber;
  const labels: Array<{ readonly name: string }> = [];
  if (gitHubPullRequest.otherLabel) labels.push({ name: "bug" });
  if (gitHubPullRequest.preview) labels.push({ name: PREVIEW_LABEL });
  let repo: { readonly id: number } | null = { id: REPOSITORY_GITHUB_ID };
  if (gitHubPullRequest.origin === "fork") repo = { id: FORK_GITHUB_ID };
  if (gitHubPullRequest.origin === "deleted fork") repo = null;
  let state: "open" | "closed" = "closed";
  if (gitHubPullRequest.open) state = "open";
  return {
    number,
    state,
    user: { id: gitHubPullRequest.author, login: `user${gitHubPullRequest.author}` },
    labels,
    head: { ref: `branch-${number}`, sha: gitHubPullRequest.head, repo },
    base: { repo: { id: REPOSITORY_GITHUB_ID } },
  };
};

/** GitHub and the repository's settings as a step finds them, for the model and the fakes alike. */
type Snapshot = {
  readonly setting: PullRequestSandboxSetting;
  readonly planAllows: boolean;
  readonly activityAnswers: boolean;
  readonly pusherOf: ReadonlyMap<string, GitHubUser>;
  readonly pullRequests: ReadonlyMap<PullRequestNumber, GitHubPullRequest>;
};

type PlanStep =
  | {
      readonly kind: "sandbox state";
      readonly pullRequest: PullRequestNumber;
      readonly state: SandboxState;
    }
  | { readonly kind: "none" }
  | (Exclude<Delivered, { readonly kind: "none" }> & { readonly github: Snapshot });

/** Plays the history on GitHub's side, so each step carries what sbx is told and what GitHub says. */
const resolve = (pullRequestHistory: PullRequestHistory): ReadonlyArray<PlanStep> => {
  const world = freshWorld(pullRequestHistory.setting);
  return pullRequestHistory.steps.map((given): PlanStep => {
    if (given.kind === "sandbox state") return given;
    const delivered = advanceGitHub(world, given);
    if (delivered.kind === "none") return delivered;
    return { ...delivered, github: cloneWorld(world) };
  });
};
type PullRequestPlan = ReturnType<typeof resolve>;

const cloneWorld = (world: World): World => ({
  ...world,
  pusherOf: new Map(world.pusherOf),
  pullRequests: new Map(
    [...world.pullRequests].map(([number, gitHubPullRequest]) => [
      number,
      { ...gitHubPullRequest, commits: [...gitHubPullRequest.commits] },
    ]),
  ),
});

// ---------------------------------------------------------------------------------------------
// The model: sbx's side, from the laws' sentences.

/** Qualifying: open, from the repository itself, and wanted by the setting; the plan has no say. */
const qualifies = (snapshot: Snapshot, gitHubPullRequest: GitHubPullRequest) => {
  const { setting } = snapshot;
  if (!gitHubPullRequest.open || gitHubPullRequest.origin !== "repository") return false;
  if (setting === "all") return true;
  return setting === "labelled" && gitHubPullRequest.preview;
};

/** The voucher: the member who added `preview` with this event, else who pushed the head. */
const isVouched = (
  snapshot: Snapshot,
  gitHubPullRequest: GitHubPullRequest,
  labeledBy: number | null,
  pushedBy: number | null,
) => {
  if (labeledBy !== null && isMember(labeledBy)) return true;
  let pusher: number | null = pushedBy;
  if (pusher === null && snapshot.activityAnswers) {
    pusher = snapshot.pusherOf.get(gitHubPullRequest.head) ?? null;
  }
  return pusher !== null && isMember(pusher);
};

const modelApply = (
  snapshot: Snapshot,
  kept: Map<PullRequestNumber, KeptSandbox>,
  pullRequestNumber: PullRequestNumber,
  labeledBy: number | null,
  pushedBy: number | null,
  reportsWhy: boolean,
  states: Set<string>,
): Array<SbxEffect> => {
  const number = pullRequestNumber;
  const gitHubPullRequest = snapshot.pullRequests.get(number);
  if (gitHubPullRequest === undefined) return [];
  const keptSandbox = kept.get(number);
  const { head } = gitHubPullRequest;
  if (!qualifies(snapshot, gitHubPullRequest)) {
    if (gitHubPullRequest.open && gitHubPullRequest.origin !== "repository") {
      states.add("a fork's pull request");
    }
    if (keptSandbox === undefined) return [];
    kept.delete(number);
    states.add("a sandbox deleted");
    return [{ kind: "delete", pullRequest: number, head: null }];
  }
  if (!snapshot.planAllows) {
    if (keptSandbox === undefined) {
      states.add("nothing started on a plan without them");
      return [];
    }
    states.add("a sandbox kept on a plan without them");
  }
  if (keptSandbox?.head === head) return [];
  const vouched = isVouched(snapshot, gitHubPullRequest, labeledBy, pushedBy);
  if (labeledBy !== null && isMember(labeledBy)) states.add("a label vouches");
  if (pushedBy !== null && !isMember(pushedBy)) states.add("a stranger's push");
  if (labeledBy === null && pushedBy === null && vouched) states.add("GitHub's activity vouches");
  if (keptSandbox !== undefined && !vouched) {
    states.add("a head not followed");
    if (!reportsWhy) return [];
    return [{ kind: "report head not followed", pullRequest: number, head }];
  }
  if (keptSandbox !== undefined) {
    keptSandbox.head = head;
    states.add("a sandbox moves to a vouched head");
    const effects: Array<SbxEffect> = [{ kind: "record head", pullRequest: number, head }];
    if (keptSandbox.state === SandboxStates.Running || keptSandbox.state === SandboxStates.Failed) {
      keptSandbox.state = SandboxStates.Restarting;
      effects.push({ kind: "restart", pullRequest: number, head: null });
    } else {
      states.add("a vouched head recorded without a restart");
    }
    return effects;
  }
  if (!vouched) {
    states.add("not started without a voucher");
    if (!reportsWhy) return [];
    return [{ kind: "report not started", pullRequest: number, head }];
  }
  kept.set(number, { state: SandboxStates.Creating, head });
  states.add("a sandbox created");
  return [{ kind: "create", pullRequest: number, head }];
};

const modelReconcile = (
  snapshot: Snapshot,
  kept: Map<PullRequestNumber, KeptSandbox>,
  complete: boolean,
  githubAnswers: boolean,
  states: Set<string>,
): Array<SbxEffect> => {
  const deleteAll = (numbers: ReadonlyArray<PullRequestNumber>) =>
    numbers.map((number): SbxEffect => {
      kept.delete(number);
      states.add("a sandbox deleted");
      return { kind: "delete", pullRequest: number, head: null };
    });
  if (snapshot.setting === "off") {
    if (kept.size > 0) states.add("turned off with sandboxes kept");
    return deleteAll([...kept.keys()]);
  }
  if (!githubAnswers) return [];
  const listed = PULL_REQUESTS.filter(
    (number) => snapshot.pullRequests.get(number)?.open === true && (complete || number === 1),
  );
  const effects = listed.flatMap((number) =>
    modelApply(snapshot, kept, number, null, null, false, states),
  );
  if (!complete) {
    if (kept.size > 0) states.add("a cut-short listing deletes nothing");
    return effects;
  }
  const notOpen = [...kept.keys()].filter((number) => !listed.includes(number));
  if (notOpen.length > 0) states.add("a complete listing deletes a closed pull request's sandbox");
  return [...effects, ...deleteAll(notOpen)];
};

type Expected = {
  readonly steps: ReadonlyArray<ReadonlyArray<SbxEffect>>;
  readonly states: ReadonlyArray<string>;
};

const byPullRequestAndKind = (leftSbxEffect: SbxEffect, rightSbxEffect: SbxEffect) =>
  leftSbxEffect.pullRequest - rightSbxEffect.pullRequest ||
  leftSbxEffect.kind.localeCompare(rightSbxEffect.kind);

const model = (pullRequestPlan: PullRequestPlan): Expected => {
  const kept = new Map<PullRequestNumber, KeptSandbox>();
  const states = new Set<string>();
  const steps = pullRequestPlan.map((planStep): ReadonlyArray<SbxEffect> => {
    if (planStep.kind === "none") return [];
    if (planStep.kind === "sandbox state") {
      const keptSandbox = kept.get(planStep.pullRequest);
      if (keptSandbox !== undefined) keptSandbox.state = planStep.state;
      return [];
    }
    if (planStep.kind === "reconcile") {
      return modelReconcile(
        planStep.github,
        kept,
        planStep.complete,
        planStep.githubAnswers,
        states,
      ).toSorted(byPullRequestAndKind);
    }
    return modelApply(
      planStep.github,
      kept,
      planStep.pullRequest,
      planStep.labeledBy,
      planStep.pushedBy,
      true,
      states,
    ).toSorted(byPullRequestAndKind);
  });
  return { steps, states: [...states] };
};

// ---------------------------------------------------------------------------------------------
// The driver: the real service over fakes that hold GitHub's side and sbx's sandboxes.

const ORGANIZATION = organizationIdOf(1);
const REPOSITORY: PullRequestRepository = {
  id: repositoryIdOf(1),
  organizationId: ORGANIZATION,
  connectionId: connectionIdOf(1),
  owner: "acme",
  name: "app",
  githubId: REPOSITORY_GITHUB_ID,
  githubInstallationId: 1,
  pullRequestSandboxes: "all",
};
const sandboxOfPullRequest = (pullRequestNumber: PullRequestNumber) =>
  sandboxIdOf(100 + pullRequestNumber);
const pullRequestOfSandbox = (sandboxId: string) =>
  PULL_REQUESTS.find((number) => sandboxOfPullRequest(number) === sandboxId);

type ConnectionDetails = Effect.Success<
  ReturnType<Connection["Service"]["connectionForNewSandbox"]>
>;

const connectionDetails: ConnectionDetails = {
  id: connectionIdOf(1),
  providerId: "e2b",
  providerName: "E2B",
  keyParts: ["API key"],
  connectionSettings: [],
  settings: {},
  apiUrl: null,
  keyStatus: "accepted",
  keyEnding: "1234",
  baseImageStatus: "built",
  baseImageError: null,
  baseImageBuiltAt: new Date(0),
  isDefault: true,
  baseImageBehind: false,
};

const keptOf = (kept: Map<PullRequestNumber, KeptSandbox>, sandboxId: string) => {
  const number = pullRequestOfSandbox(sandboxId);
  if (number === undefined) return undefined;
  const keptSandbox = kept.get(number);
  if (keptSandbox === undefined) return undefined;
  return { number, keptSandbox };
};

const runPlan = async (pullRequestPlan: PullRequestPlan) => {
  let github: Snapshot = freshWorld("off");
  let listingComplete = true;
  let githubAnswers = true;
  const kept = new Map<PullRequestNumber, KeptSandbox>();
  let effects: Array<SbxEffect> = [];
  const rowOf = (pullRequestNumber: PullRequestNumber, keptSandbox: KeptSandbox) =>
    storedSandboxOf({
      id: sandboxOfPullRequest(pullRequestNumber),
      organizationId: ORGANIZATION,
      createdByUserId: null,
      state: keptSandbox.state,
      externalId: null,
      pullRequestNumber,
      pullRequestHead: keptSandbox.head,
    });
  const mocks = Layer.mergeAll(
    Layer.mock(SandboxStore)({
      pullRequestSandboxes: (_repositoryId, number) =>
        Effect.sync(() =>
          [...kept]
            .filter(([keptNumber]) => number === null || keptNumber === number)
            .toSorted(([left], [right]) => left - right)
            .map(([keptNumber, keptSandbox]) => ({
              id: sandboxOfPullRequest(keptNumber),
              state: keptSandbox.state,
              pullRequestNumber: keptNumber,
              pullRequestHead: keptSandbox.head,
            })),
        ),
      recordPullRequestHead: (sandboxId, head) =>
        Effect.sync(() => {
          const keptPullRequest = keptOf(kept, sandboxId);
          if (keptPullRequest === undefined) return;
          keptPullRequest.keptSandbox.head = head;
          effects.push({ kind: "record head", pullRequest: keptPullRequest.number, head });
        }),
      insertSandbox: (newSandbox) =>
        Effect.sync(() => {
          const { pullRequest } = newSandbox;
          const number = PULL_REQUESTS.find((candidate) => candidate === pullRequest?.number);
          if (
            pullRequest === undefined ||
            pullRequest === null ||
            number === undefined ||
            kept.has(number)
          ) {
            return Option.none();
          }
          const keptSandbox = { state: SandboxStates.Creating, head: pullRequest.head };
          kept.set(number, keptSandbox);
          effects.push({ kind: "create", pullRequest: number, head: pullRequest.head });
          return Option.some(rowOf(number, keptSandbox));
        }),
      applyAction: ({ sandboxId, action }) =>
        Effect.suspend(() => {
          const keptPullRequest = keptOf(kept, sandboxId);
          if (keptPullRequest === undefined) {
            return Effect.die(new Error("An action on a sandbox the fake doesn't keep."));
          }
          if (action === "delete") {
            kept.delete(keptPullRequest.number);
            effects.push({ kind: "delete", pullRequest: keptPullRequest.number, head: null });
          } else {
            keptPullRequest.keptSandbox.state = SandboxStates.Restarting;
            effects.push({ kind: "restart", pullRequest: keptPullRequest.number, head: null });
          }
          return Effect.succeed(rowOf(keptPullRequest.number, keptPullRequest.keptSandbox));
        }),
    }),
    Layer.mock(Auth)({
      verifications: unusedVerifications,
      memberOfGitHubUser: (githubUserId) => {
        if (isMember(githubUserId)) return Effect.succeed(userIdOf(githubUserId));
        return Effect.succeed(null);
      },
    }),
    Layer.mock(GitHubApp)({
      pusherOf: (_repository, _branch, commit) =>
        Effect.suspend(() => {
          if (!github.activityAnswers) {
            return Effect.fail(
              new GitHubError({
                operation: "pusherOf",
                failure: "unavailable",
                retryable: true,
                message: "GitHub is down.",
              }),
            );
          }
          return Effect.succeed(github.pusherOf.get(commit) ?? null);
        }),
      openPullRequests: () =>
        Effect.sync(() => {
          if (!githubAnswers) return null;
          const pullRequests = PULL_REQUESTS.flatMap((number) => {
            const gitHubPullRequest = github.pullRequests.get(number);
            if (gitHubPullRequest?.open !== true) return [];
            if (!listingComplete && number !== 1) return [];
            return [pullRequestOf(number, gitHubPullRequest)];
          });
          return { pullRequests, complete: listingComplete };
        }),
    }),
    Layer.mock(BillingPlan)({ includes: () => Effect.sync(() => github.planAllows) }),
    Layer.mock(Connection)({
      connectionForNewSandbox: () => Effect.succeed(connectionDetails),
    }),
    Layer.mock(PullRequestReport)({
      reportNotStarted: (_repository, pullRequest) =>
        Effect.sync(() => {
          const number = PULL_REQUESTS.find((candidate) => candidate === pullRequest.number);
          if (number === undefined) return;
          effects.push({ kind: "report not started", pullRequest: number, head: pullRequest.head });
        }),
      reportHeadNotFollowed: (sandboxId, head) =>
        Effect.sync(() => {
          const number = pullRequestOfSandbox(sandboxId);
          if (number === undefined) return;
          effects.push({ kind: "report head not followed", pullRequest: number, head });
        }),
    }),
  );
  const seen: Array<ReadonlyArray<SbxEffect> | { readonly crashed: string }> = [];
  const pullRequestSandboxModule = await loadOwned(
    () => import("@sbx/server/sandbox/PullRequestSandbox"),
  );
  if ("crashed" in pullRequestSandboxModule) return [pullRequestSandboxModule];
  const { PullRequestSandbox } = pullRequestSandboxModule;
  const services = PullRequestSandbox.layerNoDeps.pipe(Layer.provide(mocks));
  for (const planStep of pullRequestPlan) {
    effects = [];
    if (planStep.kind === "none") {
      seen.push([]);
      continue;
    }
    if (planStep.kind === "sandbox state") {
      const keptSandbox = kept.get(planStep.pullRequest);
      if (keptSandbox !== undefined) keptSandbox.state = planStep.state;
      seen.push([]);
      continue;
    }
    github = planStep.github;
    const repository = { ...REPOSITORY, pullRequestSandboxes: github.setting };
    let program: Effect.Effect<void, GitHubError, PullRequestSandbox> = Effect.void;
    if (planStep.kind === "reconcile") {
      listingComplete = planStep.complete;
      githubAnswers = planStep.githubAnswers;
      program = PullRequestSandbox.use((pullRequestSandbox) =>
        pullRequestSandbox.reconcileRepository(repository),
      );
    }
    const gitHubPullRequest =
      planStep.kind === "event" && github.pullRequests.get(planStep.pullRequest);
    if (planStep.kind === "event" && gitHubPullRequest) {
      const pullRequest = pullRequestOf(planStep.pullRequest, gitHubPullRequest);
      program = PullRequestSandbox.use((pullRequestSandbox) =>
        pullRequestSandbox.applyPullRequest(repository, pullRequest, {
          labeledBy: planStep.labeledBy,
          pushedBy: planStep.pushedBy,
          reportsWhy: true,
        }),
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- a history's steps happen one after another
    const ending = await endingOf(program, services);
    if (ending.kind === "died") {
      seen.push({ crashed: ending.defect });
      continue;
    }
    seen.push(effects.toSorted(byPullRequestAndKind));
  }
  return seen;
};

const driver = async (
  pullRequestPlan: PullRequestPlan,
  observe: (checkpoint: string, value: Awaited<ReturnType<typeof runPlan>>) => void,
) => {
  observe("steps", await runPlan(pullRequestPlan));
};

const STEPS_CHECKPOINT = "steps";

const SeenSteps = Schema.Array(
  Schema.Union([Schema.Array(SbxEffect), Schema.Struct({ crashed: Schema.String })]),
);

/** Compares each step's effects of the kinds a law speaks of, and names the first that differs. */
const compareSteps = (
  law: string,
  kinds: ReadonlyArray<SbxEffect["kind"]>,
  observations: ReadonlyArray<Observation>,
  expected: Expected,
) => {
  const seenValue = observations.find(
    (observation) => observation.checkpoint === STEPS_CHECKPOINT,
  )?.value;
  if (!Schema.is(SeenSteps)(seenValue)) {
    return (
      differs(STEPS_CHECKPOINT, law, seenValue, expected.steps, "no steps were recorded") ?? pass
    );
  }
  const ofKinds = (
    stepEffects: ReadonlyArray<SbxEffect> | { readonly crashed: string } | undefined,
  ) => {
    if (stepEffects === undefined || !Array.isArray(stepEffects)) return stepEffects ?? null;
    return stepEffects.filter((stepEffect) => kinds.includes(stepEffect.kind));
  };
  for (const [index, owed] of expected.steps.entries()) {
    const difference = differs(`step ${index}`, law, ofKinds(seenValue[index]), ofKinds(owed));
    if (difference !== undefined) return difference;
  }
  return pass;
};

const at = (pullRequestNumber: PullRequestNumber) => ({ pullRequest: pullRequestNumber });
const openBy = (
  gitHubUser: GitHubUser,
  pullRequestNumber: PullRequestNumber = 1,
  origin: Origin = "repository",
): Step => ({ kind: "open", ...at(pullRequestNumber), by: gitHubUser, origin });
const pushBy = (
  gitHubUser: GitHubUser,
  pullRequestNumber: PullRequestNumber = 1,
  backTo: number | null = null,
): Step => ({ kind: "push", ...at(pullRequestNumber), by: gitHubUser, backTo });
const labelBy = (
  gitHubUser: GitHubUser,
  added: boolean,
  preview = true,
  pullRequestNumber: PullRequestNumber = 1,
): Step => ({ kind: "label", ...at(pullRequestNumber), by: gitHubUser, added, preview });
const stateOf = (sandboxState: SandboxState, pullRequestNumber: PullRequestNumber = 1): Step => ({
  kind: "sandbox state",
  ...at(pullRequestNumber),
  state: sandboxState,
});
const closeOf = (pullRequestNumber: PullRequestNumber = 1, lost = false): Step => ({
  kind: "close",
  ...at(pullRequestNumber),
  lost,
});
const reconcile = (complete = true, githubAnswers = true): Step => ({
  kind: "reconcile",
  complete,
  githubAnswers,
});

const constructed = [
  {
    name: "a stranger pushes to a member's pull request",
    enters: [
      "a sandbox created",
      "a stranger's push",
      "a head not followed",
      "a sandbox moves to a vouched head",
    ],
    build: (): PullRequestHistory => ({
      setting: "all",
      steps: [openBy(1), stateOf("running"), pushBy(3), pushBy(1), stateOf("running"), pushBy(4)],
    }),
  },
  {
    name: "a member's label vouches for a stranger's head",
    enters: [
      "not started without a voucher",
      "a label vouches",
      "a sandbox created",
      "a head not followed",
    ],
    build: (): PullRequestHistory => ({
      setting: "all",
      steps: [
        openBy(3),
        labelBy(4, true, false),
        labelBy(1, true),
        pushBy(4),
        labelBy(2, false, false),
        labelBy(1, false),
        labelBy(2, true),
      ],
    }),
  },
  {
    name: "forks",
    enters: ["a fork's pull request"],
    build: (): PullRequestHistory => ({
      setting: "all",
      steps: [
        openBy(1, 1, "fork"),
        openBy(2, 2, "deleted fork"),
        pushBy(1),
        labelBy(1, true),
        reconcile(),
      ],
    }),
  },
  {
    name: "the labelled setting",
    enters: ["a sandbox created", "a sandbox deleted", "a label vouches"],
    build: (): PullRequestHistory => ({
      setting: "labelled",
      steps: [openBy(1), labelBy(3, true), labelBy(3, false), labelBy(2, true), labelBy(4, false)],
    }),
  },
  {
    name: "closed, reopened, closed while no one listened",
    enters: [
      "a sandbox created",
      "a sandbox deleted",
      "a complete listing deletes a closed pull request's sandbox",
    ],
    build: (): PullRequestHistory => ({
      setting: "all",
      steps: [openBy(1), closeOf(), openBy(1), closeOf(1, true), reconcile(false), reconcile()],
    }),
  },
  {
    name: "force-pushes back to earlier commits",
    enters: ["a head not followed", "a sandbox moves to a vouched head"],
    build: (): PullRequestHistory => ({
      setting: "all",
      steps: [
        openBy(1),
        stateOf("running"),
        pushBy(3),
        pushBy(3, 1, 1),
        pushBy(1),
        pushBy(1, 1, 2),
        pushBy(4, 1, 3),
        reconcile(),
      ],
    }),
  },
  {
    name: "GitHub's activity goes away and comes back",
    enters: ["not started without a voucher", "GitHub's activity vouches", "a sandbox created"],
    build: (): PullRequestHistory => ({
      setting: "all",
      steps: [
        { kind: "activity", answers: false },
        openBy(1),
        { kind: "activity", answers: true },
        reconcile(),
      ],
    }),
  },
  {
    name: "the plan stops allowing pull request sandboxes",
    enters: [
      "a sandbox created",
      "a sandbox deleted",
      "a sandbox kept on a plan without them",
      "nothing started on a plan without them",
      "turned off with sandboxes kept",
      "a sandbox moves to a vouched head",
    ],
    build: (): PullRequestHistory => ({
      setting: "all",
      steps: [
        openBy(1),
        { kind: "plan", allows: false },
        reconcile(),
        openBy(2, 2),
        openBy(3, 2),
        pushBy(3, 2),
        pushBy(2),
        pushBy(3),
        closeOf(),
        openBy(1),
        reconcile(),
        { kind: "plan", allows: true },
        reconcile(),
        pushBy(2),
        pushBy(1, 2),
        { kind: "plan", allows: false },
        { kind: "setting", setting: "off", githubAnswers: false },
        { kind: "setting", setting: "all", githubAnswers: true },
      ],
    }),
  },
  {
    name: "a cut-short listing",
    enters: ["a cut-short listing deletes nothing", "a sandbox created"],
    build: (): PullRequestHistory => ({
      setting: "all",
      steps: [
        openBy(1),
        openBy(1, 2),
        closeOf(2, true),
        reconcile(false),
        reconcile(true, false),
        reconcile(),
      ],
    }),
  },
  {
    name: "a vouched head while the sandbox is paused, failed or busy",
    enters: ["a vouched head recorded without a restart", "a sandbox moves to a vouched head"],
    build: (): PullRequestHistory => ({
      setting: "all",
      steps: [
        openBy(1),
        stateOf("paused"),
        pushBy(2),
        stateOf("failed"),
        pushBy(1),
        stateOf("pausing"),
        pushBy(2),
        stateOf("creating"),
        pushBy(1),
      ],
    }),
  },
];

const histories = {
  arbitrary: pullRequestHistories,
  states: [
    "a sandbox created",
    "a sandbox deleted",
    "a fork's pull request",
    "a label vouches",
    "a stranger's push",
    "GitHub's activity vouches",
    "a head not followed",
    "a sandbox moves to a vouched head",
    "a vouched head recorded without a restart",
    "not started without a voucher",
    "a cut-short listing deletes nothing",
    "a complete listing deletes a closed pull request's sandbox",
    "a sandbox kept on a plan without them",
    "nothing started on a plan without them",
    "turned off with sandboxes kept",
  ],
  runs: 60,
  fixedSeeds: [1],
  constructed,
  bases: 2,
};

/** Changes the trace's first effect of one kind, as `corrupt` says; nothing when there is none. */
const corruptFirst = (
  trace: ReadonlyArray<Observation>,
  kind: SbxEffect["kind"],
  corrupt: (stepEffect: SbxEffect) => ReadonlyArray<SbxEffect>,
) =>
  trace.map((observation) => {
    if (observation.checkpoint !== STEPS_CHECKPOINT || !Schema.is(SeenSteps)(observation.value)) {
      return observation;
    }
    let changed = false;
    const value = observation.value.map((stepEffects) => {
      if (!Array.isArray(stepEffects)) return stepEffects;
      return stepEffects.flatMap((stepEffect) => {
        if (changed || stepEffect.kind !== kind) return [stepEffect];
        changed = true;
        return corrupt(stepEffect);
      });
    });
    return { ...observation, value };
  });

oracleProperty({
  id: "access/pull-request-vouched-head",
  owns: ["apps/server/src/sandbox/PullRequestSandbox.ts"],
  law: {
    statement:
      "For every history of pushes, labels, opening, closing, settings, plans and reconciles by members and strangers, every head sbx creates a pull request's sandbox on or moves it to is one a member vouched for: pushed by a linked member (the synchronize's sender, else the newest push of that commit in GitHub's activity for the branch) or labeled preview by one while it was the head; a fork's pull request never gets a sandbox.",
    authority:
      "docs/design.md, 'Pull request sandboxes'; AGENTS.md, Sign-in ('never for a fork, and runs a head only once a member vouches for it: they pushed it (the synchronize event's sender, else GitHub's activity for the branch) or added the label while it was the head. A vouched push records the new head (pull_request_head) and restarts it'); PullRequestSandbox.ts, vouchingMemberOf's doc comment ('Its author vouches for nothing').",
    limits:
      "Members are those whose linked GitHub account Auth.memberOfGitHubUser finds; how it finds them is Auth's. Two pull requests, four GitHub users.",
  },
  histories,
  resolve,
  model,
  reached: (_plan, _trace, expected) => expected.states,
  driver,
  check: (_plan, observations, expected) =>
    compareSteps("vouched head", ["create", "record head"], observations, expected),
  calibrations: [
    {
      name: "a stranger's push followed",
      law: "vouched head",
      history: { constructed: "a stranger pushes to a member's pull request" },
      corrupt: (trace) =>
        corruptFirst(trace, "report head not followed", (stepEffect) => [
          { ...stepEffect, kind: "record head" },
        ]),
    },
  ],
});

oracleProperty({
  id: "access/pull-request-sandboxes",
  owns: ["apps/server/src/sandbox/PullRequestSandbox.ts"],
  law: {
    statement:
      "For every history, a pull request gets a sandbox when it qualifies (open, from the repository itself, wanted by the setting: all, or labelled with preview), a member vouched for its head and the plan has pull request sandboxes; it keeps it while it qualifies, whatever the plan becomes, and loses it when an event shows it closed or no longer qualifying, when the setting turns it off, or when a complete listing no longer has it open; a listing GitHub cut short, or didn't give, deletes nothing.",
    authority:
      "AGENTS.md, Sign-in ('gives its open pull requests a sandbox each ... it is deleted when the pull request closes or stops qualifying'); PullRequestSandbox.ts, PullRequestSandbox's and reconcileRepository's doc comments ('A listing GitHub cut short deletes nothing'). Decision by Batuhan Cakir (GitHub Batuhan1999), 2026-12-29: when a plan drops to Free, existing pull request sandboxes stay until their pull request closes, and new pull requests get none.",
    limits:
      "The fake store deletes at once, where the real one passes through deleting; a create the plan's running limit or the connection refuses is not generated.",
  },
  histories,
  resolve,
  model,
  reached: (_plan, _trace, expected) => expected.states,
  driver,
  check: (_plan, observations, expected) =>
    compareSteps("sandboxes", ["create", "delete"], observations, expected),
  calibrations: [
    {
      name: "a closed pull request's sandbox kept",
      law: "sandboxes",
      history: { constructed: "closed, reopened, closed while no one listened" },
      corrupt: (trace) => corruptFirst(trace, "delete", () => []),
    },
    {
      name: "a sandbox started on a plan without them",
      law: "sandboxes",
      history: { constructed: "the plan stops allowing pull request sandboxes" },
      corrupt: (trace) =>
        corruptFirst(trace, "record head", (stepEffect) => [
          stepEffect,
          { kind: "create", pullRequest: 2, head: "c2" },
        ]),
    },
  ],
});

oracleProperty({
  id: "access/pull-request-follows",
  owns: ["apps/server/src/sandbox/PullRequestSandbox.ts"],
  law: {
    statement:
      "For every history, a vouched new head restarts a running or failed sandbox and is only recorded for one in any other state; an unvouched head leaves the sandbox on the head it has; and only an event, never the reconcile, reports why a head isn't followed or a sandbox wasn't started, and on a plan without pull request sandboxes nothing reports the latter.",
    authority:
      "PullRequestSandbox.ts, moveToHead's doc comment ('A running or failed sandbox restarts on it; a paused one moves on its next resume, so pushes don't wake it; an operation in flight restarts on it when it ends') and applyPullRequest's ('reportsWhy comments when it doesn't, which an event does and the hourly reconcile doesn't'); AGENTS.md, Sign-in ('any other push leaves it on the head it has, and the comment says why').",
    limits: "The comment's wording is not observed, only which report is made for which head.",
  },
  histories,
  resolve,
  model,
  reached: (_plan, _trace, expected) => expected.states,
  driver,
  check: (_plan, observations, expected) =>
    compareSteps(
      "follows",
      ["record head", "restart", "report not started", "report head not followed"],
      observations,
      expected,
    ),
  calibrations: [
    {
      name: "a running sandbox left on its old head",
      law: "follows",
      history: { constructed: "a stranger pushes to a member's pull request" },
      corrupt: (trace) => corruptFirst(trace, "restart", () => []),
    },
  ],
});
