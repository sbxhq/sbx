import {
  DEFAULT_SANDBOX_SIZE,
  type ApplicationState,
  type ConnectionId,
  type IdleTimeoutMinutes,
  isRunningSandboxState,
  isStartingAction,
  newId,
  newOperationId,
  recipeProcessesOf,
  recipeSettingsOf,
  RunningSandboxState,
  STARTER_RECIPE,
  type OperationId,
  type OrganizationId,
  type RepositoryId,
  type SandboxAction,
  SandboxEvents,
  SandboxId,
  SandboxNotFound,
  checkoutPathOf,
  SandboxStates,
  type UserId,
} from "@sbx/contract";
import { and, count, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { agentSessions } from "../agent/schema.ts";
import { BillingPlan } from "../billing/BillingPlan.ts";
import { Database } from "../database/Database.ts";
import { images } from "../image/schema.ts";
import { previewEnvOf } from "../preview/previewAddress.ts";
import { recipes, repositories } from "../repository/schema.ts";
import { ServerConfig } from "../ServerConfig.ts";
import {
  fingerprintOf,
  recipeStepsInCheckoutOf,
  repositoryStepsOf,
  templateBuildOf,
} from "../repository/templateBuild.ts";
import { WebhookReceiver } from "../webhook/WebhookReceiver.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { SandboxRun, SandboxRunJob, sandboxQueueOf } from "./messages.ts";
import {
  initialRecord,
  nextStep,
  type SandboxGoal,
  type Outcome,
  type RecordedEvent,
  type SandboxEvent,
  transition,
  Transition,
} from "./SandboxMachine.ts";
import { type OutcomeRecording, OutcomeRecordings, type SandboxSetup } from "./operationFields.ts";
import { isInOperation, readRecord } from "./SandboxRecord.ts";
import * as tables from "./schema.ts";

export type Actor = Data.TaggedEnum<{
  Person: { readonly userId: UserId };
  Job: {};
  Provider: { readonly providerEventId: string };
}>;
export const Actor = Data.taggedEnum<Actor>();

class RevisionConflict extends Schema.TaggedError<RevisionConflict>()("RevisionConflict", {}) {}

/** The sandbox changed after an observation looked at it, so what it saw no longer applies. */
class ObservationOutdated extends Schema.TaggedError<ObservationOutdated>()(
  "ObservationOutdated",
  {},
) {}

/** How long the health check waits when the recipe doesn't say. */
const DEFAULT_HEALTH_TIMEOUT_SECONDS = 120;

/** The sandbox's connection's base image, and its repository's template on that connection. */
const baseImages = alias(images, "base_images");
const templateImages = alias(images, "template_images");

const whileRevisionConflicts = Schedule.exponential("5 millis").pipe(
  Schedule.jittered,
  Schedule.upTo({ times: 10 }),
  Schedule.setInputType<unknown>(),
  Schedule.while(({ input }) => Schema.is(RevisionConflict)(input)),
);

/** How long a history entry's detail may be; a failure's output tail alone can fill it. */
const DETAIL_CHARACTERS = 4000;

/** Its start (what failed) and its end (the output's last lines), when it is too long. */
const boundedDetail = (detail: string) => {
  if (detail.length <= DETAIL_CHARACTERS) return detail;
  const headCharacters = 500;
  return `${detail.slice(0, headCharacters)}\n…\n${detail.slice(-(DETAIL_CHARACTERS - headCharacters - 3))}`;
};

const eventDetail = (recordedEvent: RecordedEvent): string | null => {
  if (recordedEvent._tag === SandboxEvents.Failed) return boundedDetail(recordedEvent.message);
  if (recordedEvent._tag === SandboxEvents.Provisioned) return recordedEvent.externalId;
  if (recordedEvent._tag === SandboxEvents.ApplicationChanged) {
    if (recordedEvent.message === undefined) return recordedEvent.applicationState;
    return boundedDetail(`${recordedEvent.applicationState}: ${recordedEvent.message}`);
  }
  return null;
};

const storedEventOf = (
  sandbox: tables.StoredSandbox,
  recordedEvent: RecordedEvent,
  actor: Actor,
) => {
  let operationId = sandbox.operationId;
  if ("operationId" in recordedEvent) operationId = recordedEvent.operationId;
  const actorColumns = Actor.$match(actor, {
    Person: ({ userId }) => ({ actorUserId: userId, providerEventId: null }),
    Provider: ({ providerEventId }) => ({ actorUserId: null, providerEventId }),
    Job: () => ({ actorUserId: null, providerEventId: null }),
  });
  return {
    ...actorColumns,
    organizationId: sandbox.organizationId,
    sandboxId: sandbox.id,
    type: recordedEvent._tag,
    fromState: sandbox.state,
    operationId,
    detail: eventDetail(recordedEvent),
  };
};

const pullRequestOf = (sandboxSource: {
  readonly pullRequestNumber: number | null;
  readonly pullRequestHead: string | null;
}) => {
  const { pullRequestNumber, pullRequestHead } = sandboxSource;
  if (pullRequestNumber === null || pullRequestHead === null) return null;
  return { number: pullRequestNumber, head: pullRequestHead };
};

/** The services a recipe names, as the plan wants them. */
const recipeServicesOf = (sbxYaml: string | null) =>
  Object.entries(recipeSettingsOf(sbxYaml ?? STARTER_RECIPE.sbxYaml).services ?? {}).map(
    ([name, recipeService]) => ({
      name,
      serviceId: recipeService.service,
      options: { ...recipeService.with },
    }),
  );

/**
 * The sandbox's write and read path that the API, the observer, the jobs and the operation's
 * steps share: every change goes through the machine (`applyEvent`), and an operation starts by
 * storing its `SandboxRunJob` with the write that started it (`startOperation`).
 */
export class SandboxStore extends Context.Service<SandboxStore>()(
  "@sbx/server/sandbox/SandboxStore",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const { previewUrl } = yield* ServerConfig;
      const webhookReceiver = yield* WebhookReceiver;
      const outbox = yield* Outbox;
      const billingPlan = yield* BillingPlan;

      // Commit the operation and its job together so a failed write cannot start a VM.
      const startOperation = (
        startedSandbox: { readonly id: SandboxId; readonly organizationId: OrganizationId },
        operationId: OperationId,
      ) =>
        outbox.enqueue(SandboxRunJob, {
          queue: sandboxQueueOf(startedSandbox.id),
          deduplicationKey: operationId,
          organizationId: startedSandbox.organizationId,
          payload: SandboxRun.make({ sandboxId: startedSandbox.id, operationId }),
        });

      const findOne = Effect.fnUntraced(function* (
        sandboxId: SandboxId,
        organizationId?: OrganizationId,
      ) {
        const conditions = [eq(tables.sandboxes.id, sandboxId)];
        if (organizationId !== undefined) {
          conditions.push(eq(tables.sandboxes.organizationId, organizationId));
        }
        const [storedSandbox] = yield* database
          .select()
          .from(tables.sandboxes)
          .where(and(...conditions))
          .pipe(Effect.orDie);
        if (storedSandbox === undefined) {
          return yield* new SandboxNotFound({ message: "There is no such sandbox." });
        }
        return storedSandbox;
      });

      /** Whether an agent session runs in the sandbox, so sbx started its vendor's runner there. */
      const hasRunner = Effect.fn("SandboxStore.hasRunner")(function* (sandboxId: SandboxId) {
        const [agentSandbox] = yield* database
          .select({ id: tables.sandboxes.id })
          .from(tables.sandboxes)
          .innerJoin(agentSessions, eq(agentSessions.sandboxId, tables.sandboxes.id))
          .where(eq(tables.sandboxes.id, sandboxId))
          .pipe(Effect.orDie);
        return agentSandbox !== undefined;
      });

      const countRunning = Effect.fn("SandboxStore.countRunning")(function* (
        organizationId: OrganizationId,
        excludedSandboxId: SandboxId | null,
      ) {
        const conditions = [
          eq(tables.sandboxes.organizationId, organizationId),
          inArray(tables.sandboxes.state, [...RunningSandboxState.literals]),
        ];
        if (excludedSandboxId !== null) conditions.push(ne(tables.sandboxes.id, excludedSandboxId));
        const [counted] = yield* database
          .select({ running: count() })
          .from(tables.sandboxes)
          .where(and(...conditions))
          .pipe(Effect.orDie);
        return counted?.running ?? 0;
      });

      const applyEvent = Effect.fnUntraced(function* (input: {
        readonly sandboxId: SandboxId;
        readonly organizationId?: OrganizationId;
        readonly sandboxEvent: SandboxEvent;
        readonly actor: Actor;
        /** For an observation: the revision it looked at; a sandbox that moved on since is left alone. */
        readonly atRevision?: number;
      }) {
        const { sandboxId, sandboxEvent, actor } = input;
        const sandbox = yield* findOne(sandboxId, input.organizationId);
        if (input.atRevision !== undefined && sandbox.revision !== input.atRevision) {
          return yield* new ObservationOutdated();
        }
        const currentRecord = yield* readRecord(sandbox);
        const transitionResult = transition(currentRecord, sandboxEvent);
        if (Result.isFailure(transitionResult)) {
          return yield* transitionResult.failure;
        }
        const sandboxTransition = transitionResult.success;
        if (Transition.$is("Unchanged")(sandboxTransition)) return Option.some(sandbox);
        const storedEvent = storedEventOf(sandbox, sandboxTransition.recordedEvent, actor);
        return yield* database
          .transaction(
            Effect.fnUntraced(function* (transaction) {
              const stillAtReadRevision = and(
                eq(tables.sandboxes.id, sandboxId),
                eq(tables.sandboxes.revision, sandbox.revision),
              );
              if (Transition.$is("Removed")(sandboxTransition)) {
                const deletedSandboxes = yield* transaction
                  .delete(tables.sandboxes)
                  .where(stillAtReadRevision)
                  .returning();
                if (deletedSandboxes.length === 0) return yield* new RevisionConflict();
                yield* transaction
                  .insert(tables.sandboxEvents)
                  .values({ ...storedEvent, toState: null, revision: sandbox.revision + 1 });
                return Option.none();
              }
              const nextRecord = sandboxTransition.sandbox;
              // A sandbox that starts running counts as used: its TTL runs from then.
              let startedRunning = {};
              if (
                nextRecord.state === SandboxStates.Running &&
                sandbox.state !== SandboxStates.Running
              ) {
                startedRunning = { lastActiveAt: DateTime.toDateUtc(yield* DateTime.now) };
              }
              const [updatedSandbox] = yield* transaction
                .update(tables.sandboxes)
                .set({ ...nextRecord, ...startedRunning })
                .where(stillAtReadRevision)
                .returning();
              if (updatedSandbox === undefined) return yield* new RevisionConflict();
              yield* transaction.insert(tables.sandboxEvents).values({
                ...storedEvent,
                toState: nextRecord.state,
                revision: nextRecord.revision,
              });
              return Option.some(updatedSandbox);
            }),
          )
          .pipe(Effect.catchTag(["EffectDrizzleQueryError", "SqlError"], Effect.die));
      }, Effect.retry(whileRevisionConflicts));

      /**
       * A person's or sbx's action through the machine, and the operation it starts, stored in the
       * same transaction. With `atRevision`, a sandbox that changed since is left alone. Resuming or
       * restarting one that isn't running is refused when the plan runs no more at once.
       */
      const applyAction = Effect.fnUntraced(function* (input: {
        readonly sandboxId: SandboxId;
        readonly organizationId?: OrganizationId;
        readonly action: SandboxAction;
        readonly actor: Actor;
        readonly atRevision?: number;
      }) {
        const { action, ...target } = input;
        const sandboxEvent: SandboxEvent = { _tag: action, operationId: newOperationId() };
        return yield* Effect.gen(function* () {
          if (isStartingAction(action)) {
            const startedSandbox = yield* findOne(target.sandboxId, target.organizationId);
            if (!isRunningSandboxState(startedSandbox.state)) {
              yield* billingPlan.allowRunningSandbox(
                startedSandbox.organizationId,
                countRunning(startedSandbox.organizationId, startedSandbox.id),
              );
            }
          }
          const appliedSandbox = yield* applyEvent({ ...target, sandboxEvent }).pipe(
            Effect.catchTags({
              StaleOperation: Effect.die,
              OutcomeNotPossible: Effect.die,
              RevisionConflict: Effect.die,
            }),
          );
          if (Option.isNone(appliedSandbox)) {
            return yield* Effect.die(new Error("An action never removes a sandbox"));
          }
          if (appliedSandbox.value.operationId === sandboxEvent.operationId) {
            yield* startOperation(appliedSandbox.value, sandboxEvent.operationId);
          }
          return appliedSandbox.value;
        }).pipe(outbox.withTransaction);
      });

      // SSH, previews and session jobs poll. If the row changes, the next poll decides what to do.
      const ensure = Effect.fn("SandboxStore.ensure")(function* ({
        organizationId,
        sandboxId,
        state,
        stateDetail,
        revision,
        actor,
        goal,
        retryFailed = false,
      }: Pick<tables.StoredSandbox, "organizationId" | "state" | "revision"> & {
        readonly sandboxId: SandboxId;
        readonly actor: Actor;
        readonly goal: SandboxGoal;
        readonly retryFailed?: boolean;
        readonly stateDetail?: tables.StoredSandbox["stateDetail"];
      }) {
        const step = nextStep(state, goal, retryFailed);
        if (step === "ready" || step === "wait")
          return { status: step, message: `The sandbox is ${state}.` } as const;
        if (step === "failed") {
          let message = "The sandbox failed.";
          if (stateDetail?._tag === "ProviderMissing") message = "Its VM is gone at the provider.";
          if (stateDetail?._tag === "OperationFailed") message = stateDetail.message;
          return { status: step, message } as const;
        }
        // Never restart a sandbox that recovered after the caller read it.
        const advanced = yield* applyAction({
          organizationId,
          sandboxId,
          actor,
          action: step,
          atRevision: revision,
        }).pipe(
          Effect.catchTags({
            ObservationOutdated: () => Effect.succeed(null),
            SandboxNotFound: () => Effect.succeed(null),
            CommandNotAllowed: Effect.die,
          }),
        );
        if (!advanced)
          return { status: "wait", message: "The sandbox changed. Checking again." } as const;
        return { status: "wait", message: `The sandbox is ${advanced.state}.` } as const;
      });

      /**
       * A new sandbox and its create, stored in one transaction; none when its repository already
       * has a sandbox for that pull request.
       */
      const insertSandbox = Effect.fn("SandboxStore.insertSandbox")(function* (newSandbox: {
        readonly organizationId: OrganizationId;
        readonly repositoryId: RepositoryId;
        readonly connectionId: ConnectionId;
        readonly branch: string;
        readonly idleTimeoutMinutes: IdleTimeoutMinutes;
        /** None for a pull request's, which sbx starts. */
        readonly createdByUserId: UserId | null;
        readonly pullRequest: { readonly number: number; readonly head: string } | null;
      }) {
        const { pullRequest, ...columns } = newSandbox;
        const sandboxId = yield* Schema.decodeEffect(SandboxId)(newId("sandbox")).pipe(
          Effect.orDie,
        );
        const operationId = newOperationId();
        const firstRecord = initialRecord(operationId);
        return yield* Effect.gen(function* () {
          yield* billingPlan.allowRunningSandbox(
            columns.organizationId,
            countRunning(columns.organizationId, null),
          );
          const insertedSandbox = yield* database
            .transaction(
              Effect.fnUntraced(function* (transaction) {
                const [storedSandbox] = yield* transaction
                  .insert(tables.sandboxes)
                  .values({
                    ...columns,
                    id: sandboxId,
                    pullRequestNumber: pullRequest?.number ?? null,
                    pullRequestHead: pullRequest?.head ?? null,
                    ...firstRecord,
                  })
                  .onConflictDoNothing()
                  .returning();
                if (storedSandbox === undefined) return Option.none<tables.StoredSandbox>();
                yield* transaction.insert(tables.sandboxEvents).values({
                  organizationId: columns.organizationId,
                  sandboxId,
                  type: SandboxEvents.Create,
                  fromState: null,
                  toState: firstRecord.state,
                  operationId,
                  revision: firstRecord.revision,
                  actorUserId: columns.createdByUserId,
                  detail: null,
                });
                return Option.some(storedSandbox);
              }),
            )
            .pipe(Effect.orDie);
          if (Option.isSome(insertedSandbox)) {
            yield* startOperation(insertedSandbox.value, operationId);
          }
          return insertedSandbox;
        }).pipe(outbox.withTransaction);
      });

      /** None once `operationId` no longer owns the sandbox. */
      const readOperation = Effect.fn("SandboxStore.readOperation")(function* (
        sandboxId: SandboxId,
        operationId: OperationId,
      ) {
        const [storedSandbox] = yield* database
          .select()
          .from(tables.sandboxes)
          .where(eq(tables.sandboxes.id, sandboxId))
          .pipe(Effect.orDie);
        if (storedSandbox === undefined) return Option.none();
        const sandboxRecord = yield* readRecord(storedSandbox);
        if (!isInOperation(sandboxRecord) || sandboxRecord.operationId !== operationId) {
          return Option.none();
        }
        return Option.some({
          operation: sandboxRecord.state,
          organizationId: storedSandbox.organizationId,
          connectionId: storedSandbox.connectionId,
          externalId: sandboxRecord.externalId,
          receivesEvents: yield* webhookReceiver.receivesEvents(storedSandbox.connectionId),
        });
      });

      /** Recording the same outcome twice changes nothing. */
      const record = Effect.fn("SandboxStore.record")(function* (
        sandboxId: SandboxId,
        outcome: Outcome,
      ) {
        return yield* applyEvent({
          sandboxId,
          sandboxEvent: outcome,
          actor: Actor.Job(),
        }).pipe(
          Effect.as<OutcomeRecording>(OutcomeRecordings.Recorded),
          Effect.catchTags({
            StaleOperation: () => Effect.succeed<OutcomeRecording>(OutcomeRecordings.Stale),
            SandboxNotFound: () => Effect.succeed<OutcomeRecording>(OutcomeRecordings.Stale),
            CommandNotAllowed: Effect.die,
            OutcomeNotPossible: Effect.die,
            RevisionConflict: Effect.die,
            ObservationOutdated: Effect.die,
          }),
        );
      });

      /**
       * What the sandbox starts from and how its app runs; none once the sandbox is gone or its
       * connection has no base image.
       */
      const readSetup = Effect.fn("SandboxStore.readSetup")(function* (sandboxId: SandboxId) {
        const [sandboxSource] = yield* database
          .select({
            baseImage: baseImages.reference,
            createdByUserId: tables.sandboxes.createdByUserId,
            branch: tables.sandboxes.branch,
            pullRequestNumber: tables.sandboxes.pullRequestNumber,
            pullRequestHead: tables.sandboxes.pullRequestHead,
            template: templateImages.reference,
            templateFingerprint: templateImages.builtFingerprint,
            repository: {
              owner: repositories.owner,
              name: repositories.name,
              defaultBranch: repositories.defaultBranch,
              githubId: repositories.githubId,
              githubInstallationId: repositories.githubInstallationId,
            },
            dockerfile: recipes.dockerfile,
            sbxYaml: recipes.sbxYaml,
          })
          .from(tables.sandboxes)
          .leftJoin(
            baseImages,
            and(
              eq(baseImages.connectionId, tables.sandboxes.connectionId),
              isNull(baseImages.repositoryId),
            ),
          )
          .innerJoin(repositories, eq(repositories.id, tables.sandboxes.repositoryId))
          .leftJoin(recipes, eq(recipes.repositoryId, tables.sandboxes.repositoryId))
          .leftJoin(
            templateImages,
            and(
              eq(templateImages.repositoryId, tables.sandboxes.repositoryId),
              eq(templateImages.connectionId, tables.sandboxes.connectionId),
            ),
          )
          .where(eq(tables.sandboxes.id, sandboxId))
          .pipe(Effect.orDie);
        if (sandboxSource === undefined || sandboxSource.baseImage === null) {
          return Option.none<SandboxSetup>();
        }
        const { repository } = sandboxSource;
        const settings = recipeSettingsOf(sandboxSource.sbxYaml ?? STARTER_RECIPE.sbxYaml);
        const recipeFiles = {
          dockerfile: sandboxSource.dockerfile ?? STARTER_RECIPE.dockerfile,
          sbxYaml: sandboxSource.sbxYaml ?? STARTER_RECIPE.sbxYaml,
        };
        let image = sandboxSource.baseImage;
        let fromTemplate = false;
        // Only a template built from the recipe as it is now: an older one lacks what the recipe
        // added since, so the sandbox starts from the base image and runs the recipe instead.
        if (
          sandboxSource.template !== null &&
          sandboxSource.templateFingerprint === templateBuildOf(repository, recipeFiles).fingerprint
        ) {
          image = sandboxSource.template;
          fromTemplate = true;
        }
        const recipeStepsInCheckout = recipeStepsInCheckoutOf(repository, recipeFiles);
        return Option.some<SandboxSetup>({
          image,
          fromTemplate,
          size: settings.size ?? DEFAULT_SANDBOX_SIZE,
          // Without a token: the VM's git gets one through its env, when the steps run.
          repositorySteps: repositoryStepsOf(repository, recipeFiles, null, sandboxSource.branch),
          recipeStepsInCheckout,
          recipeFingerprint: fingerprintOf(recipeStepsInCheckout),
          checkout: {
            path: checkoutPathOf(repository.name),
            branch: sandboxSource.branch,
            defaultBranch: repository.defaultBranch,
          },
          setup: settings.setup ?? null,
          processes: recipeProcessesOf(settings),
          healthTimeoutSeconds: settings.health_timeout ?? DEFAULT_HEALTH_TIMEOUT_SECONDS,
          // The recipe's own env wins over the names sbx sets.
          env: { ...previewEnvOf(previewUrl, sandboxId, sandboxSource.sbxYaml), ...settings.env },
          services: recipeServicesOf(sandboxSource.sbxYaml),
          repository: {
            owner: repository.owner,
            name: repository.name,
            githubId: repository.githubId,
            githubInstallationId: repository.githubInstallationId,
          },
          createdByUserId: sandboxSource.createdByUserId,
          pullRequest: pullRequestOf(sandboxSource),
        });
      });

      /** The services its repository's recipe names now. */
      const readRecipeServices = Effect.fn("SandboxStore.readRecipeServices")(function* (
        sandboxId: SandboxId,
      ) {
        const [sandboxRecipe] = yield* database
          .select({ sbxYaml: recipes.sbxYaml })
          .from(tables.sandboxes)
          .leftJoin(recipes, eq(recipes.repositoryId, tables.sandboxes.repositoryId))
          .where(eq(tables.sandboxes.id, sandboxId))
          .pipe(Effect.orDie);
        return recipeServicesOf(sandboxRecipe?.sbxYaml ?? null);
      });

      /** The sandbox's revision now, none once it is gone: what a health check is about. */
      const readRevision = Effect.fn("SandboxStore.readRevision")(function* (sandboxId: SandboxId) {
        const [readSandbox] = yield* database
          .select({ revision: tables.sandboxes.revision })
          .from(tables.sandboxes)
          .where(eq(tables.sandboxes.id, sandboxId))
          .pipe(Effect.orDie);
        return readSandbox?.revision ?? null;
      });

      /**
       * Records what a health check found, as an observation. It counts only while the sandbox is
       * still at `checkedRevision`, read before the check began: a check that outlived a restart is
       * about an app that is gone, and a sandbox no longer running ignores it.
       */
      const observeApplication = Effect.fn("SandboxStore.observeApplication")(function* (
        sandboxId: SandboxId,
        checkedRevision: number,
        applicationState: ApplicationState,
        message: string | null,
      ) {
        let sandboxEvent: SandboxEvent = {
          _tag: SandboxEvents.ApplicationChanged,
          applicationState,
        };
        if (message !== null) {
          sandboxEvent = {
            _tag: SandboxEvents.ApplicationChanged,
            applicationState,
            message: boundedDetail(message),
          };
        }
        yield* applyEvent({
          sandboxId,
          sandboxEvent,
          actor: Actor.Job(),
          atRevision: checkedRevision,
        }).pipe(
          Effect.catchTags({
            SandboxNotFound: () => Effect.void,
            CommandNotAllowed: () => Effect.void,
            ObservationOutdated: () => Effect.void,
            StaleOperation: Effect.die,
            OutcomeNotPossible: Effect.die,
            RevisionConflict: Effect.die,
          }),
        );
      });

      const connectionHasSandboxes = Effect.fn("SandboxStore.connectionHasSandboxes")(function* (
        connectionId: ConnectionId,
      ) {
        const [connectionSandbox] = yield* database
          .select({ id: tables.sandboxes.id })
          .from(tables.sandboxes)
          .where(eq(tables.sandboxes.connectionId, connectionId))
          .limit(1)
          .pipe(Effect.orDie);
        return connectionSandbox !== undefined;
      });

      const repositoryHasSandboxes = Effect.fn("SandboxStore.repositoryHasSandboxes")(function* (
        repositoryId: RepositoryId,
      ) {
        const [repositorySandbox] = yield* database
          .select({ id: tables.sandboxes.id })
          .from(tables.sandboxes)
          .where(eq(tables.sandboxes.repositoryId, repositoryId))
          .limit(1)
          .pipe(Effect.orDie);
        return repositorySandbox !== undefined;
      });

      /**
       * Marks the sandbox used now, for a preview request or SSH: `last_active_at` is outside the
       * machine's record, so this raises no revision and records no event.
       */
      const markActive = Effect.fn("SandboxStore.markActive")(function* (sandboxId: SandboxId) {
        yield* database
          .update(tables.sandboxes)
          .set({ lastActiveAt: DateTime.toDateUtc(yield* DateTime.now) })
          .where(eq(tables.sandboxes.id, sandboxId))
          .pipe(Effect.orDie);
      });

      const pastTtl = and(
        eq(tables.sandboxes.state, SandboxStates.Running),
        sql`coalesce(${tables.sandboxes.lastActiveAt}, ${tables.sandboxes.updatedAt}) + ${tables.sandboxes.idleTimeoutMinutes} * interval '1 minute' < now()`,
      );

      /** Whether any running sandbox is unused past its TTL: the minute's pause looks only then. */
      const anyUnusedPastTtl = Effect.fn("SandboxStore.anyUnusedPastTtl")(function* () {
        const [unusedSandbox] = yield* database
          .select({ id: tables.sandboxes.id })
          .from(tables.sandboxes)
          .where(pastTtl)
          .limit(1)
          .pipe(Effect.orDie);
        return unusedSandbox !== undefined;
      });

      /** The running sandboxes unused for longer than their TTL: what sbx pauses unless they work. */
      const unusedPastTtl = Effect.fn("SandboxStore.unusedPastTtl")(function* () {
        return yield* database
          .select({
            id: tables.sandboxes.id,
            revision: tables.sandboxes.revision,
            connectionId: tables.sandboxes.connectionId,
            externalId: tables.sandboxes.externalId,
            lastActiveAt: tables.sandboxes.lastActiveAt,
            updatedAt: tables.sandboxes.updatedAt,
          })
          .from(tables.sandboxes)
          .where(pastTtl)
          .pipe(Effect.orDie);
      });

      return {
        countRunning,
        startOperation,
        insertSandbox,
        findOne,
        hasRunner,
        markActive,
        anyUnusedPastTtl,
        unusedPastTtl,
        applyEvent,
        applyAction,
        ensure,
        readOperation,
        record,
        readSetup,
        readRecipeServices,
        readRevision,
        observeApplication,
        connectionHasSandboxes,
        repositoryHasSandboxes,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(BillingPlan.layer),
    Layer.provide(Database.layer),
    Layer.provide(WebhookReceiver.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(ServerConfig.layer),
  );
}
