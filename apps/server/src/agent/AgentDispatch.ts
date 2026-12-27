import {
  type AgentAccountId,
  AGENT_JOB_ENDS,
  type AgentJob,
  AgentJobOperations,
  AgentSessionNotStarted,
  AgentSessionNotStartedYet,
  AgentSessionStates,
  AgentSessionTypeUnknown,
  type ApplicationState,
  type AgentVendorId,
  checkoutPathOf,
  type ConnectionId,
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  type OrganizationId,
  type RepositoryId,
  type SandboxId,
  APPLICATION_ENV_HOOK,
  SANDBOX_HOME,
  SandboxEvents,
  SandboxStates,
  UserId,
  fullNameOf,
} from "@sbx/contract";
import { and, eq, inArray, lt, ne, sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { members, users } from "../auth/schema.ts";
import { Connection } from "../connection/Connection.ts";
import { Database } from "../database/Database.ts";
import { Repository } from "../repository/Repository.ts";
import { repositories } from "../repository/schema.ts";
import { Sandbox } from "../sandbox/api/Sandbox.ts";
import { Actor, SandboxStore } from "../sandbox/SandboxStore.ts";
import { sandboxes } from "../sandbox/schema.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { agentRunnerOf } from "./runner/agentRunnerOf.ts";
import { AgentAccount } from "./AgentAccount.ts";
import { AgentLink } from "./AgentLink.ts";
import { agentAccounts, agentSessions } from "./schema.ts";
import startRunnerScript from "./scripts/start-runner.sh" with { type: "text" };
import stopRunnerScript from "./scripts/stop-runner.sh" with { type: "text" };

/** How long a runner must keep running to count as started: a refused token ends it in seconds. */
const RUNNER_GRACE_SECONDS = 15;
const RUNNER_START_TIMEOUT = Duration.minutes(2);
/** How long an agent session's sandbox may stay paused before sbx deletes it (owner, 2026-12-21). */
const PAUSED_SESSION_LIFETIME = Duration.days(3);

const requests = {
  spawn: { goal: "workspace", pending: AgentSessionStates.Starting },
  pause: { goal: "stopped", pending: AgentSessionStates.Pausing },
  delete: { goal: "deleted", pending: AgentSessionStates.Deleting },
} as const;

/**
 * Where the app is as the runner starts, for the vendor's setup log: the spawn doesn't wait for it,
 * so what happens later reaches the agent in the sandbox instead.
 */
const applicationNoteOf = (sessionSandbox: {
  readonly repositoryName: string | null;
  readonly applicationState: ApplicationState | null;
  readonly applicationDetail: string | null;
}) => {
  if (sessionSandbox.repositoryName === null) {
    return "sbx knows no repository for this session, so the sandbox has no checkout or app of sbx's: the agent clones the repository itself.";
  }
  switch (sessionSandbox.applicationState) {
    case "healthy":
    case "unverified":
      return "Its app is up.";
    case "failed": {
      const lastLine = (sessionSandbox.applicationDetail ?? "").trimEnd().split("\n").at(-1) ?? "";
      return `Its app failed (${lastLine}); the agent is told with its next command, and \`sbx-app status\` in the sandbox prints all of it.`;
    }
    case "stopped":
      return "Its app's processes have stopped; a restart in sbx starts them again.";
    case "starting":
    case "unprepared":
    case null:
      return "Its app starts in the background (services, setup, processes); the agent is told once it is up or failed, and `sbx-app wait` in the sandbox waits for it.";
  }
};

/** What the vendor's setup log calls a new sandbox. */
const sandboxNameOf = (
  sandboxRepository: { readonly owner: string; readonly name: string } | null,
  branch: string | null,
) => {
  if (sandboxRepository === null) return "a plain sandbox, with no repository of sbx's";
  return `a sandbox of ${fullNameOf(sandboxRepository)} on ${branch ?? ""}`;
};

/** sbx's checkout, for the runner to work in; a plain sandbox has none. */
const checkoutOf = (sessionSandbox: SessionSandbox) => {
  if (sessionSandbox.repositoryName === null || sessionSandbox.defaultBranch === null) return null;
  return {
    path: checkoutPathOf(sessionSandbox.repositoryName),
    defaultBranch: sessionSandbox.defaultBranch,
  };
};

/** The session's person acts on its sandbox; an agent sandbox always has one. */
const actorOf = (createdByUserId: UserId | null) => {
  if (createdByUserId === null) return Actor.Job();
  return Actor.Person({ userId: createdByUserId });
};

/** Another job about the same session created its sandbox first; this one's is rolled back. */
class SessionCreatedMeanwhile extends Schema.TaggedError<SessionCreatedMeanwhile>()(
  "SessionCreatedMeanwhile",
  {},
) {}

type JobAccount = {
  readonly id: AgentAccountId;
  readonly organizationId: OrganizationId;
  /** None for an organization's account, whose sessions say who started them. */
  readonly userId: UserId | null;
  readonly vendorId: AgentVendorId;
};

type SessionSandbox = {
  readonly sandboxId: SandboxId;
  readonly createdByUserId: UserId | null;
  readonly revision: number;
  readonly externalId: string | null;
  readonly connectionId: ConnectionId;
  /** None, with no owner or default branch, for a plain sandbox. */
  readonly repositoryName: string | null;
  readonly repositoryOwner: string | null;
  readonly defaultBranch: string | null;
  readonly applicationState: ApplicationState | null;
  readonly applicationDetail: string | null;
};

/**
 * A vendor's jobs for its sessions (spawn, pause, delete), one sandbox per session. Every job is safe
 * to repeat and answers at once with where its session is; `sbx-dispatch` asks again until the job
 * has ended. A spawn's token is used only here, to start the runner through the provider's
 * command call: it reaches no workflow, table, log or provider argument.
 */
export class AgentDispatch extends Context.Service<AgentDispatch>()(
  "@sbx/server/agent/AgentDispatch",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const sandbox = yield* Sandbox;
      const sandboxStore = yield* SandboxStore;
      const repository = yield* Repository;
      const connection = yield* Connection;
      const outbox = yield* Outbox;
      const agentAccount = yield* AgentAccount;
      const agentLink = yield* AgentLink;

      const repositoryOfType = Effect.fnUntraced(function* (
        jobAccount: JobAccount,
        sessionType: string | null,
      ) {
        const runner = agentRunnerOf(jobAccount.vendorId);
        const organizationRepositories = yield* repository.list(jobAccount.organizationId);
        const typeOf = (typedRepository: { readonly owner: string; readonly name: string }) =>
          runner.sessionTypeOf(typedRepository);
        const named = organizationRepositories.filter(
          (typedRepository) =>
            sessionType !== null &&
            typeOf(typedRepository).toLowerCase() === sessionType.toLowerCase(),
        );
        const [namedRepository, ...sameType] = named;
        if (namedRepository !== undefined && sameType.length === 0) return namedRepository;
        const label = runner.sessionTypeLabel.toLowerCase();
        if (namedRepository !== undefined) {
          return yield* new AgentSessionTypeUnknown({
            sessionType,
            message: `Several repositories have the ${label.replace(/s$/u, "")} ${sessionType ?? ""}: ${named.map(fullNameOf).join(", ")}. Rename one on GitHub, or remove one from sbx.`,
          });
        }
        // No repository, or one sbx doesn't know: the session gets a plain sandbox.
        return null;
      });

      /**
       * Whose the session's sandbox is: the account's member, or, when the vendor says who started
       * the session, the organization's member with that verified email, or who linked it. Any other
       * email gets a link to link it with.
       */
      const creatorOf = Effect.fnUntraced(function* (jobAccount: JobAccount, agentJob: AgentJob) {
        // A member's own account runs only as them, whatever email a job names.
        if (jobAccount.userId !== null) return jobAccount.userId;
        const { requesterEmail } = agentJob;
        if (requesterEmail === null) {
          return yield* new AgentSessionNotStarted({
            message: "The session came without the email of who started it.",
          });
        }
        const [requester] = yield* database
          .select({ userId: members.userId })
          .from(agentAccounts)
          .innerJoin(members, eq(members.organizationId, agentAccounts.organizationId))
          .innerJoin(users, eq(users.id, members.userId))
          .where(
            and(
              eq(agentAccounts.id, jobAccount.id),
              eq(sql`lower(${users.email})`, requesterEmail.toLowerCase()),
              eq(users.emailVerified, true),
            ),
          )
          .pipe(Effect.orDie);
        if (requester !== undefined) {
          return yield* Schema.decodeEffect(UserId)(requester.userId).pipe(Effect.orDie);
        }
        const linkedUserId = yield* agentLink.memberOf(jobAccount.id, requesterEmail);
        if (linkedUserId !== null) return linkedUserId;
        const vendorName = agentRunnerOf(jobAccount.vendorId).name;
        if (!(yield* agentLink.offer(jobAccount, requesterEmail))) {
          return yield* new AgentSessionNotStartedYet({
            message: `Your ${vendorName} email isn't linked to sbx yet, and we couldn't email you a link. Try again.`,
          });
        }
        return yield* new AgentSessionNotStarted({
          message: `Your ${vendorName} email isn't linked to sbx yet. We emailed you a link.`,
        });
      });

      /** The sandbox's creator while they are still a member of the account's organization. */
      const creatorStillMember = Effect.fnUntraced(function* (
        jobAccount: JobAccount,
        sessionSandbox: { readonly createdByUserId: UserId | null },
      ) {
        const { createdByUserId } = sessionSandbox;
        if (createdByUserId === null) return null;
        const [creatorMember] = yield* database
          .select({ userId: members.userId })
          .from(agentAccounts)
          .innerJoin(members, eq(members.organizationId, agentAccounts.organizationId))
          .where(and(eq(agentAccounts.id, jobAccount.id), eq(members.userId, createdByUserId)))
          .pipe(Effect.orDie);
        if (creatorMember === undefined) return null;
        return createdByUserId;
      });

      /** A sandbox of the session's repository, or a plain one when sbx doesn't know it. */
      const createSandboxFor = (
        jobAccount: JobAccount,
        creatorUserId: UserId,
        sessionRepository: { readonly id: RepositoryId } | null,
        agentJob: AgentJob,
      ) => {
        if (sessionRepository === null) {
          return sandbox.createPlain({
            organizationId: jobAccount.organizationId,
            userId: creatorUserId,
            idleTimeoutMinutes: DEFAULT_IDLE_TIMEOUT_MINUTES,
          });
        }
        return sandbox.create({
          organizationId: jobAccount.organizationId,
          userId: creatorUserId,
          repositoryId: sessionRepository.id,
          branch: agentJob.branch,
          idleTimeoutMinutes: DEFAULT_IDLE_TIMEOUT_MINUTES,
        });
      };

      /** The sandbox and the session's row in one transaction, so neither is ever there alone. */
      const createSession = Effect.fnUntraced(function* (
        jobAccount: JobAccount,
        agentJob: AgentJob,
      ) {
        // A vendor whose accounts are members' may show one session to several of them, when their
        // keys reach the same queue: the member whose account has it keeps it.
        const [heldElsewhere] = yield* database
          .select({ id: agentSessions.id })
          .from(agentSessions)
          .innerJoin(agentAccounts, eq(agentAccounts.id, agentSessions.agentAccountId))
          .where(
            and(
              eq(agentSessions.organizationId, jobAccount.organizationId),
              eq(agentSessions.vendorSessionId, agentJob.sessionId),
              eq(agentAccounts.vendorId, jobAccount.vendorId),
              ne(agentSessions.agentAccountId, jobAccount.id),
            ),
          )
          .pipe(Effect.orDie);
        // Not yet, rather than refused: the vendor's person sees no message, and the account that
        // has it claims it in a moment.
        if (heldElsewhere !== undefined) {
          return yield* new AgentSessionNotStartedYet({
            message: "Another member's account already runs this session.",
          });
        }
        const creatorId = yield* creatorOf(jobAccount, agentJob);
        const sessionRepository = yield* repositoryOfType(jobAccount, agentJob.sessionType);
        const created = yield* Effect.gen(function* () {
          const createdSandbox = yield* createSandboxFor(
            jobAccount,
            creatorId,
            sessionRepository,
            agentJob,
          );
          const [insertedSession] = yield* database
            .insert(agentSessions)
            .values({
              organizationId: jobAccount.organizationId,
              agentAccountId: jobAccount.id,
              vendorSessionId: agentJob.sessionId,
              sandboxId: createdSandbox.id,
            })
            .onConflictDoNothing()
            .returning({ id: agentSessions.id })
            .pipe(Effect.orDie);
          if (insertedSession === undefined) return yield* new SessionCreatedMeanwhile();
          return createdSandbox;
        }).pipe(
          outbox.withTransaction,
          Effect.asSome,
          Effect.catchTag("SessionCreatedMeanwhile", () => Effect.succeedNone),
          Effect.catchTags({
            NoConnection: ({ message }) => new AgentSessionNotStarted({ message }),
            ConnectionUnavailable: ({ message }) => new AgentSessionNotStartedYet({ message }),
            BaseImageNotBuilt: ({ message }) => new AgentSessionNotStarted({ message }),
            RepositoryNotFound: ({ message }) => new AgentSessionNotStarted({ message }),
            RunningSandboxLimitReached: ({ message }) => new AgentSessionNotStartedYet({ message }),
          }),
        );
        if (Option.isNone(created)) {
          return {
            state: AgentSessionStates.Starting,
            message: "Another job is creating its sandbox.",
          };
        }
        yield* Effect.logInfo("Created an agent session's sandbox", {
          agentAccountId: jobAccount.id,
          sandboxId: created.value.id,
        });
        return {
          state: AgentSessionStates.Starting,
          message: `Creating ${sandboxNameOf(sessionRepository, created.value.branch)} (${created.value.id}).`,
        };
      });

      const startRunner = Effect.fnUntraced(function* (
        jobAccount: JobAccount,
        sessionSandbox: SessionSandbox,
        agentJob: AgentJob,
      ) {
        const { externalId } = sessionSandbox;
        if (externalId === null) {
          return { state: AgentSessionStates.Starting, message: "The sandbox has no VM yet." };
        }
        if (agentJob.token === null) {
          return yield* new AgentSessionNotStarted({
            message: "The spawn came without a token for the session's runner.",
          });
        }
        const token = agentJob.token;
        const agentRunner = agentRunnerOf(jobAccount.vendorId);
        const launch = agentRunner.launchOf({
          sessionId: agentJob.sessionId,
          token,
          vendorUrl: agentJob.vendorUrl,
          runnerId: agentJob.runnerId,
          runnerVersion: agentJob.runnerVersion,
          checkout: checkoutOf(sessionSandbox),
        });
        const providerClient = yield* connection
          .clientFor(sessionSandbox.connectionId)
          .pipe(Effect.mapError(({ message }) => new AgentSessionNotStartedYet({ message })));
        // A vendor's output could quote the token; `exec` redacts it as a secret env value.
        const commandResult = yield* providerClient
          .exec({
            externalId,
            command: startRunnerScript,
            cwd: SANDBOX_HOME,
            env: {
              ...launch.env,
              SBX_RUNNER_PREPARE: launch.prepare,
              SBX_RUNNER_COMMAND: launch.command,
              SBX_RUNNER_GRACE_SECONDS: String(RUNNER_GRACE_SECONDS),
              SBX_STOP_RUNNER: stopRunnerScript,
              SBX_ENV_HOOK: APPLICATION_ENV_HOOK,
              SBX_AGENT_COMMAND_MARKER: agentRunner.agentCommandMarker,
            },
            timeout: RUNNER_START_TIMEOUT,
          })
          .pipe(
            Effect.mapError(
              ({ message }) =>
                new AgentSessionNotStartedYet({
                  message: `The provider couldn't start the runner in the sandbox: ${message}`,
                }),
            ),
          );
        if (commandResult.exitCode !== 0) {
          const runnerFailure = `The runner didn't start in the sandbox (exit code ${commandResult.exitCode}): ${commandResult.outputTail.trim()}`;
          // An application that failed while it was prepared may have left no checkout to work in.
          if (sessionSandbox.applicationState === "failed") {
            return yield* new AgentSessionNotStarted({
              message: `The sandbox's application failed: ${sessionSandbox.applicationDetail ?? "no reason recorded"}\n${runnerFailure}`,
            });
          }
          return yield* new AgentSessionNotStarted({ message: runnerFailure });
        }
        yield* Effect.logInfo("Started an agent session's runner", {
          agentAccountId: jobAccount.id,
          sandboxId: sessionSandbox.sandboxId,
        });
        return {
          state: AgentSessionStates.Running,
          message: `The sandbox ${sessionSandbox.sandboxId} runs, and so does ${agentRunnerOf(jobAccount.vendorId).name}'s runner in it. ${applicationNoteOf(sessionSandbox)}`,
        };
      });

      const runJob = Effect.fn("AgentDispatch.runJob")(function* (
        agentAccountId: AgentAccountId,
        agentJob: AgentJob,
      ) {
        const jobAccount = yield* agentAccount.activeAccount(agentAccountId);
        const [sessionSandbox] = yield* database
          .select({
            sandboxId: sandboxes.id,
            createdByUserId: sandboxes.createdByUserId,
            state: sandboxes.state,
            stateDetail: sandboxes.stateDetail,
            revision: sandboxes.revision,
            externalId: sandboxes.externalId,
            connectionId: sandboxes.connectionId,
            repositoryOwner: repositories.owner,
            repositoryName: repositories.name,
            defaultBranch: repositories.defaultBranch,
            applicationState: sandboxes.applicationState,
            applicationDetail: sandboxes.applicationDetail,
          })
          .from(agentSessions)
          .innerJoin(sandboxes, eq(sandboxes.id, agentSessions.sandboxId))
          .leftJoin(repositories, eq(repositories.id, sandboxes.repositoryId))
          .where(
            and(
              eq(agentSessions.agentAccountId, jobAccount.id),
              eq(sandboxes.organizationId, jobAccount.organizationId),
              eq(agentSessions.vendorSessionId, agentJob.sessionId),
            ),
          )
          .pipe(Effect.orDie);
        const { operation } = agentJob;
        if (sessionSandbox === undefined) {
          // A wake names nobody to start a new sandbox for.
          if (operation === AgentJobOperations.Spawn && agentJob.resumed) {
            return yield* new AgentSessionNotStarted({
              message: "This session's sandbox is gone. Start a new session.",
            });
          }
          if (operation === AgentJobOperations.Spawn)
            return yield* createSession(jobAccount, agentJob);
          return { state: AGENT_JOB_ENDS[operation], message: "The session has no sandbox." };
        }

        // A team's account has no member of its own, so every spawn asks again who sends it: only the
        // sandbox's creator, while still a member, gets it back. A wake names nobody, so it resumes
        // the session only while its creator is a member.
        if (jobAccount.userId === null && operation === AgentJobOperations.Spawn) {
          let requesterId: UserId | null = null;
          if (agentJob.resumed) requesterId = yield* creatorStillMember(jobAccount, sessionSandbox);
          if (!agentJob.resumed) requesterId = yield* creatorOf(jobAccount, agentJob);
          if (requesterId === null || requesterId !== sessionSandbox.createdByUserId) {
            return yield* new AgentSessionNotStarted({
              message: "This session's sandbox belongs to the person who started it.",
            });
          }
        }
        const { goal, pending } = requests[operation];
        const progress = yield* sandboxStore
          .ensure({
            ...sessionSandbox,
            organizationId: jobAccount.organizationId,
            actor: actorOf(sessionSandbox.createdByUserId),
            goal,
            retryFailed: !agentJob.repeated,
          })
          .pipe(
            Effect.catchTag(
              "RunningSandboxLimitReached",
              ({ message }) => new AgentSessionNotStartedYet({ message }),
            ),
          );
        if (progress.status === "failed")
          return yield* new AgentSessionNotStarted({ message: progress.message });
        if (progress.status === "wait") return { state: pending, message: progress.message };
        if (operation === AgentJobOperations.Spawn)
          return yield* startRunner(jobAccount, sessionSandbox, agentJob);
        return { state: AGENT_JOB_ENDS[operation], message: progress.message };
      });

      /**
       * Deletes the sandboxes of agent sessions paused or failed for longer than
       * `PAUSED_SESSION_LIFETIME`, as sbx: some vendors never send a delete, and another's may not
       * come. A paused or failed row changes only when something acts on it, so its `updated_at` is
       * when it got there.
       */
      const deletePausedSessions = Effect.fn("AgentDispatch.deletePausedSessions")(function* () {
        const pausedSessions = yield* database
          .select({
            sandboxId: sandboxes.id,
            organizationId: sandboxes.organizationId,
            revision: sandboxes.revision,
          })
          .from(agentSessions)
          .innerJoin(sandboxes, eq(sandboxes.id, agentSessions.sandboxId))
          .where(
            and(
              inArray(sandboxes.state, [SandboxStates.Paused, SandboxStates.Failed]),
              lt(
                sandboxes.updatedAt,
                sql`now() - ${Duration.toSeconds(PAUSED_SESSION_LIFETIME)} * interval '1 second'`,
              ),
            ),
          )
          .pipe(Effect.orDie);
        yield* Effect.forEach(
          pausedSessions,
          (pausedSession) =>
            sandboxStore
              .applyAction({
                sandboxId: pausedSession.sandboxId,
                organizationId: pausedSession.organizationId,
                action: SandboxEvents.Delete,
                actor: Actor.Job(),
                atRevision: pausedSession.revision,
              })
              .pipe(
                Effect.tap(() =>
                  Effect.logInfo("Deleted a long-paused agent session's sandbox", {
                    sandboxId: pausedSession.sandboxId,
                  }),
                ),
                Effect.catchTags({
                  CommandNotAllowed: () => Effect.void,
                  ObservationOutdated: () => Effect.void,
                  SandboxNotFound: () => Effect.void,
                }),
                Effect.catchCause((cause) =>
                  Effect.logWarning("Deleting a long-paused agent session's sandbox failed", cause),
                ),
              ),
          { discard: true },
        );
      });

      return { runJob, deletePausedSessions };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(AgentAccount.layer),
    Layer.provide(AgentLink.layer),
    Layer.provide(Sandbox.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(Repository.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Database.layer),
    Layer.provide(Outbox.layer),
  );
}
