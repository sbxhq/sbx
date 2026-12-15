import {
  type AgentAccountId,
  AGENT_JOB_ENDS,
  type AgentJob,
  AgentJobOperations,
  AgentSessionNotStarted,
  AgentSessionStates,
  AgentSessionTypeUnknown,
  type ApplicationState,
  type AgentVendorId,
  checkoutPathOf,
  type ConnectionId,
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  type OrganizationId,
  type SandboxId,
  SANDBOX_HOME,
  type UserId,
} from "@sbx/contract";
import { and, eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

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
import { agentSessions } from "./schema.ts";
import startRunnerScript from "./scripts/start-runner.sh" with { type: "text" };
import stopRunnerScript from "./scripts/stop-runner.sh" with { type: "text" };

/** How long a runner must keep running to count as started: a refused token ends it in seconds. */
const RUNNER_GRACE_SECONDS = 15;
const RUNNER_START_TIMEOUT = Duration.minutes(2);

const requests = {
  spawn: { goal: "running", pending: AgentSessionStates.Starting },
  pause: { goal: "stopped", pending: AgentSessionStates.Pausing },
  delete: { goal: "deleted", pending: AgentSessionStates.Deleting },
} as const;

/** Another job about the same session created its sandbox first; this one's is rolled back. */
class SessionCreatedMeanwhile extends Schema.TaggedError<SessionCreatedMeanwhile>()(
  "SessionCreatedMeanwhile",
  {},
) {}

interface JobAccount {
  readonly id: AgentAccountId;
  readonly organizationId: OrganizationId;
  readonly userId: UserId;
  readonly vendorId: AgentVendorId;
}

interface SessionSandbox {
  readonly sandboxId: SandboxId;
  readonly revision: number;
  readonly externalId: string | null;
  readonly connectionId: ConnectionId;
  readonly repositoryName: string;
  readonly repositoryOwner: string;
  readonly defaultBranch: string;
  readonly applicationState: ApplicationState | null;
  readonly applicationDetail: string | null;
}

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

      const repositoryOfType = Effect.fnUntraced(function* (
        jobAccount: JobAccount,
        sessionType: string | null,
      ) {
        const runner = agentRunnerOf(jobAccount.vendorId);
        const organizationRepositories = yield* repository.list(jobAccount.organizationId);
        const typeOf = (typedRepository: { readonly owner: string; readonly name: string }) =>
          runner.sessionTypeOf(typedRepository);
        const known = organizationRepositories.map(typeOf);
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
            message: `Several repositories have the ${label.replace(/s$/u, "")} ${sessionType ?? ""}: ${named.map(({ owner, name }) => `${owner}/${name}`).join(", ")}. Rename one on GitHub, or remove one from sbx.`,
          });
        }
        let knownTypes = `are ${known.join(", ")}`;
        if (known.length === 0) knownTypes = "come from its repositories, and it has none yet";
        let askedType = "no type";
        if (sessionType !== null) askedType = `the type ${sessionType}`;
        return yield* new AgentSessionTypeUnknown({
          sessionType,
          message: `sbx doesn't know which repository a session with ${askedType} is for. Its ${label} ${knownTypes}. ${runner.sessionTypeHelp}`,
        });
      });

      /** The sandbox and the session's row in one transaction, so neither is ever there alone. */
      const createSession = Effect.fnUntraced(function* (
        jobAccount: JobAccount,
        agentJob: AgentJob,
      ) {
        const sessionRepository = yield* repositoryOfType(jobAccount, agentJob.sessionType);
        const repositoryFullName = `${sessionRepository.owner}/${sessionRepository.name}`;
        const created = yield* Effect.gen(function* () {
          const createdSandbox = yield* sandbox.create({
            organizationId: jobAccount.organizationId,
            userId: jobAccount.userId,
            repositoryId: sessionRepository.id,
            branch: null,
            idleTimeoutMinutes: DEFAULT_IDLE_TIMEOUT_MINUTES,
          });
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
            ConnectionUnavailable: ({ message }) => new AgentSessionNotStarted({ message }),
            BaseImageNotBuilt: ({ message }) => new AgentSessionNotStarted({ message }),
            RepositoryNotFound: ({ message }) => new AgentSessionNotStarted({ message }),
            RunningSandboxLimitReached: ({ message }) => new AgentSessionNotStarted({ message }),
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
          message: `Creating a sandbox of ${repositoryFullName} on ${created.value.branch} (${created.value.id}).`,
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
        const launch = agentRunnerOf(jobAccount.vendorId).launchOf({
          token,
          vendorUrl: agentJob.vendorUrl,
          checkoutPath: checkoutPathOf(sessionSandbox.repositoryName),
          defaultBranch: sessionSandbox.defaultBranch,
        });
        const providerClient = yield* connection
          .clientFor(sessionSandbox.connectionId)
          .pipe(Effect.mapError(({ message }) => new AgentSessionNotStarted({ message })));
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
            },
            timeout: RUNNER_START_TIMEOUT,
          })
          .pipe(
            Effect.mapError(
              ({ message }) =>
                new AgentSessionNotStarted({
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
          message: `The sandbox of ${sessionSandbox.repositoryOwner}/${sessionSandbox.repositoryName} (${sessionSandbox.sandboxId}) runs, and so does ${agentRunnerOf(jobAccount.vendorId).name}'s runner in it.`,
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
          .innerJoin(repositories, eq(repositories.id, sandboxes.repositoryId))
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
          if (operation === AgentJobOperations.Spawn)
            return yield* createSession(jobAccount, agentJob);
          return { state: AGENT_JOB_ENDS[operation], message: "The session has no sandbox." };
        }

        const { goal, pending } = requests[operation];
        const progress = yield* sandboxStore
          .ensure({
            ...sessionSandbox,
            organizationId: jobAccount.organizationId,
            actor: Actor.Person({ userId: jobAccount.userId }),
            goal,
            retryFailed: !agentJob.repeated,
          })
          .pipe(
            Effect.catchTag(
              "RunningSandboxLimitReached",
              ({ message }) => new AgentSessionNotStarted({ message }),
            ),
          );
        if (progress.status === "failed")
          return yield* new AgentSessionNotStarted({ message: progress.message });
        if (progress.status === "wait") return { state: pending, message: progress.message };
        if (operation === AgentJobOperations.Spawn)
          return yield* startRunner(jobAccount, sessionSandbox, agentJob);
        return { state: AGENT_JOB_ENDS[operation], message: progress.message };
      });

      return { runJob };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(AgentAccount.layer),
    Layer.provide(Sandbox.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(Repository.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Database.layer),
    Layer.provide(Outbox.layer),
  );
}
