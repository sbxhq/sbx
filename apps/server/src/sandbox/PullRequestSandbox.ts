import {
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  PREVIEW_LABEL,
  type PullRequestSandboxSetting,
  PullRequestSandboxSettings,
  type RepositoryId,
  SandboxId,
  SandboxState,
  SandboxStates,
} from "@sbx/contract";
import { and, eq, isNotNull } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { Auth } from "../auth/Auth.ts";
import { Connection } from "../connection/Connection.ts";
import { Database } from "../database/Database.ts";
import { GitHubApp } from "../github/GitHubApp.ts";
import type { PullRequest } from "../github/fields.ts";
import type { PullRequestRepository } from "../repository/RepositorySync.ts";
import { PullRequestReport } from "./PullRequestReport.ts";
import { Actor, SandboxStore } from "./SandboxStore.ts";
import * as tables from "./schema.ts";

const KeptSandbox = Schema.Struct({
  id: SandboxId,
  state: SandboxState,
  pullRequestHead: Schema.NullOr(Schema.String),
});
type KeptSandbox = typeof KeptSandbox.Type;

/** What brought the pull request up: who added the `preview` label or pushed, when that was it. */
interface PullRequestTrigger {
  readonly labeledBy: number | null;
  readonly pushedBy: number | null;
  readonly reportsWhy: boolean;
}

const NOT_VOUCHED = `the person who pushed this commit isn't a member of the sbx team that has this repository, or hasn't linked GitHub to sbx. Its sandbox runs the code with the repository's services and env, so a member vouches for this commit by pushing it or by adding the \`${PREVIEW_LABEL}\` label (remove it first if it is there).`;

/** Whether the repository's setting wants a sandbox for the pull request, forks aside. */
const settingWants = (
  pullRequestSandboxSetting: PullRequestSandboxSetting,
  pullRequest: PullRequest,
) => {
  if (pullRequestSandboxSetting === PullRequestSandboxSettings.All) return true;
  if (pullRequestSandboxSetting === PullRequestSandboxSettings.Off) return false;
  return pullRequest.labels.some((label) => label.name === PREVIEW_LABEL);
};

/**
 * Whether the pull request should have a sandbox: open, from the repository itself (a fork's code
 * has no member behind it), and wanted by the repository's setting.
 */
const wantsSandbox = (pullRequestRepository: PullRequestRepository, pullRequest: PullRequest) =>
  pullRequest.state === "open" &&
  pullRequest.head.repo?.id === pullRequestRepository.githubId &&
  settingWants(pullRequestRepository.pullRequestSandboxes, pullRequest);

/**
 * Each pull request's sandbox, kept in line with the pull request: created on its branch when it
 * qualifies, moved to each new head, deleted once it closes or stops qualifying. From GitHub's
 * events, the hourly reconcile and a repository's change of setting.
 */
export class PullRequestSandbox extends Context.Service<PullRequestSandbox>()(
  "@sbx/server/sandbox/PullRequestSandbox",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const sandboxStore = yield* SandboxStore;
      const connection = yield* Connection;
      const auth = yield* Auth;
      const githubApp = yield* GitHubApp;
      const pullRequestReport = yield* PullRequestReport;

      const keptSandboxes = (repositoryId: RepositoryId, pullRequestNumber: number | null) => {
        const conditions = [
          eq(tables.sandboxes.repositoryId, repositoryId),
          isNotNull(tables.sandboxes.pullRequestNumber),
        ];
        if (pullRequestNumber !== null) {
          conditions.push(eq(tables.sandboxes.pullRequestNumber, pullRequestNumber));
        }
        return database
          .select({
            id: tables.sandboxes.id,
            state: tables.sandboxes.state,
            pullRequestNumber: tables.sandboxes.pullRequestNumber,
            pullRequestHead: tables.sandboxes.pullRequestHead,
          })
          .from(tables.sandboxes)
          .where(and(...conditions))
          .pipe(Effect.orDie);
      };

      /** An action sbx takes for the pull request; one another event took first is left alone. */
      const act = (keptSandbox: KeptSandbox, action: "restart" | "delete") =>
        sandboxStore.applyAction({ sandboxId: keptSandbox.id, action, actor: Actor.Job() }).pipe(
          Effect.asVoid,
          Effect.catchTags({
            CommandNotAllowed: () => Effect.void,
            SandboxNotFound: () => Effect.void,
            ObservationOutdated: Effect.die,
            RunningSandboxLimitReached: ({ message }) =>
              Effect.logInfo(
                "The plan's running limit kept a sandbox on its pull request's old head",
                {
                  sandboxId: keptSandbox.id,
                  message,
                },
              ),
          }),
        );

      /**
       * Records the new head. A running or failed sandbox restarts on it; a paused one moves on its
       * next resume, so pushes don't wake it; an operation in flight restarts on it when it ends.
       */
      const moveToHead = Effect.fnUntraced(function* (keptSandbox: KeptSandbox, head: string) {
        if (keptSandbox.pullRequestHead === head) return;
        yield* database
          .update(tables.sandboxes)
          .set({ pullRequestHead: head })
          .where(eq(tables.sandboxes.id, keptSandbox.id))
          .pipe(Effect.orDie);
        if (
          keptSandbox.state === SandboxStates.Running ||
          keptSandbox.state === SandboxStates.Failed
        ) {
          yield* act(keptSandbox, "restart");
        }
      });

      /**
       * The member who vouches for the pull request's head, matched through the GitHub account they
       * linked to sbx: whoever just added the `preview` label, or whoever pushed the head (from the
       * push's event, else GitHub's activity for the branch). Its author vouches for nothing: anyone
       * who can push to the repository can push to their branch.
       */
      const vouchingMemberOf = Effect.fnUntraced(function* (
        pullRequestRepository: PullRequestRepository,
        pullRequest: PullRequest,
        pullRequestTrigger: PullRequestTrigger,
      ) {
        const { organizationId } = pullRequestRepository;
        if (pullRequestTrigger.labeledBy !== null) {
          const labeler = yield* auth.memberOfGitHubUser(
            pullRequestTrigger.labeledBy,
            organizationId,
          );
          if (labeler !== null) return labeler;
        }
        let pusher = pullRequestTrigger.pushedBy;
        if (pusher === null) {
          pusher = yield* githubApp
            .pusherOf(pullRequestRepository, pullRequest.head.ref, pullRequest.head.sha)
            .pipe(
              Effect.catchTag("GitHubError", (error) =>
                Effect.logWarning("GitHub didn't say who pushed a pull request's head", {
                  pullRequestNumber: pullRequest.number,
                  message: error.message,
                }).pipe(Effect.as(null)),
              ),
            );
        }
        if (pusher === null) return null;
        return yield* auth.memberOfGitHubUser(pusher, organizationId);
      });

      const createSandbox = Effect.fnUntraced(function* (
        pullRequestRepository: PullRequestRepository,
        pullRequest: PullRequest,
        reportsWhy: boolean,
      ) {
        const notStarted = (reason: string) => {
          if (!reportsWhy) return Effect.void;
          return pullRequestReport.reportNotStarted(
            pullRequestRepository,
            { number: pullRequest.number, head: pullRequest.head.sha },
            reason,
          );
        };
        const { organizationId, connectionId } = pullRequestRepository;
        if (connectionId === null) {
          return yield* notStarted(
            "the repository isn't connected yet; choose the connection it runs on in sbx.",
          );
        }
        const newSandboxConnection = yield* connection
          .connectionForNewSandbox(organizationId, connectionId)
          .pipe(Effect.result);
        if (Result.isFailure(newSandboxConnection)) {
          return yield* notStarted(newSandboxConnection.failure.message);
        }
        const insertedSandbox = yield* sandboxStore
          .insertSandbox({
            organizationId,
            repositoryId: pullRequestRepository.id,
            connectionId: newSandboxConnection.success.id,
            branch: pullRequest.head.ref,
            idleTimeoutMinutes: DEFAULT_IDLE_TIMEOUT_MINUTES,
            createdByUserId: null,
            pullRequest: { number: pullRequest.number, head: pullRequest.head.sha },
          })
          .pipe(Effect.result);
        if (Result.isFailure(insertedSandbox)) {
          return yield* notStarted(insertedSandbox.failure.message);
        }
        const createdSandbox = insertedSandbox.success;
        // Another delivery for the pull request created it a moment before.
        if (Option.isNone(createdSandbox)) return;
        yield* Effect.logInfo("Started a pull request's sandbox", {
          repository: `${pullRequestRepository.owner}/${pullRequestRepository.name}`,
          pullRequestNumber: pullRequest.number,
          sandboxId: createdSandbox.value.id,
        });
      });

      /**
       * Brings the pull request's sandbox in line with the pull request as GitHub describes it. It
       * runs a head only once a member vouches for it (`vouchingMemberOf`); `reportsWhy` comments
       * when it doesn't, which an event does and the hourly reconcile doesn't, so it doesn't edit
       * those comments every hour.
       */
      const applyPullRequest = Effect.fn("PullRequestSandbox.applyPullRequest")(function* (
        pullRequestRepository: PullRequestRepository,
        pullRequest: PullRequest,
        pullRequestTrigger: PullRequestTrigger,
      ) {
        const [keptSandbox] = yield* keptSandboxes(pullRequestRepository.id, pullRequest.number);
        if (!wantsSandbox(pullRequestRepository, pullRequest)) {
          if (keptSandbox !== undefined) yield* act(keptSandbox, "delete");
          return;
        }
        if (keptSandbox?.pullRequestHead === pullRequest.head.sha) return;
        const vouchingMember = yield* vouchingMemberOf(
          pullRequestRepository,
          pullRequest,
          pullRequestTrigger,
        );
        if (keptSandbox !== undefined) {
          if (vouchingMember !== null) return yield* moveToHead(keptSandbox, pullRequest.head.sha);
          if (!pullRequestTrigger.reportsWhy) return;
          return yield* pullRequestReport.reportHeadNotFollowed(
            keptSandbox.id,
            pullRequest.head.sha,
            NOT_VOUCHED,
          );
        }
        if (vouchingMember === null) {
          if (!pullRequestTrigger.reportsWhy) return;
          return yield* pullRequestReport.reportNotStarted(
            pullRequestRepository,
            { number: pullRequest.number, head: pullRequest.head.sha },
            NOT_VOUCHED,
          );
        }
        yield* createSandbox(pullRequestRepository, pullRequest, pullRequestTrigger.reportsWhy);
      });

      /**
       * Compares the repository's open pull requests with its pull request sandboxes and creates or
       * deletes what differs; with the setting off, deletes them all. A listing GitHub cut short
       * deletes nothing.
       */
      const reconcileRepository = Effect.fn("PullRequestSandbox.reconcileRepository")(function* (
        pullRequestRepository: PullRequestRepository,
      ) {
        const repositorySandboxes = yield* keptSandboxes(pullRequestRepository.id, null);
        if (pullRequestRepository.pullRequestSandboxes === PullRequestSandboxSettings.Off) {
          return yield* Effect.forEach(
            repositorySandboxes,
            (keptSandbox) => act(keptSandbox, "delete"),
            { discard: true },
          );
        }
        const openPullRequests = yield* githubApp.openPullRequests(pullRequestRepository);
        if (openPullRequests === null) return;
        yield* Effect.forEach(
          openPullRequests.pullRequests,
          (pullRequest) =>
            applyPullRequest(pullRequestRepository, pullRequest, {
              labeledBy: null,
              pushedBy: null,
              reportsWhy: false,
            }),
          { discard: true },
        );
        if (!openPullRequests.complete) return;
        const openNumbers = new Set(
          openPullRequests.pullRequests.map((pullRequest) => pullRequest.number),
        );
        yield* Effect.forEach(
          repositorySandboxes.filter(
            (keptSandbox) =>
              keptSandbox.pullRequestNumber !== null &&
              !openNumbers.has(keptSandbox.pullRequestNumber),
          ),
          (keptSandbox) => act(keptSandbox, "delete"),
          { discard: true },
        );
      });

      return { applyPullRequest, reconcileRepository };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(SandboxStore.layer),
    Layer.provide(PullRequestReport.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Auth.layer),
    Layer.provide(GitHubApp.layer),
    Layer.provide(Database.layer),
  );
}
