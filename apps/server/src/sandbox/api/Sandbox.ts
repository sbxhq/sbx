import {
  type AgentVendorId,
  type ConnectionId,
  type RepositoryId,
  SandboxActionNotAllowed,
  SandboxNotFound,
  NoConnection,
  OperationFailed,
  type OrganizationId,
  type SandboxAction,
  type SandboxDetails,
  type SandboxId,
  type IdleTimeoutMinutes,
  LOGIN_USERS,
  type ProviderId,
  SandboxCredentialRefused,
  SandboxStates,
  SandboxStatuses,
  checkoutPathOf,
  SANDBOX_HOME,
  type UserId,
  type WebhookId,
  fullNameOf,
  recipeServicesOf,
} from "@sbx/contract";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { agentAccounts, agentSessions } from "../../agent/schema.ts";
import { members } from "../../auth/schema.ts";
import { connections } from "../../connection/schema.ts";
import { Database } from "../../database/Database.ts";
import { GitHub } from "../../github/GitHub.ts";
import { sandboxPreviewsOf } from "../../preview/previewAddress.ts";
import { Repository } from "../../repository/Repository.ts";
import { recipes, repositories } from "../../repository/schema.ts";
import { ServerConfig } from "../../ServerConfig.ts";
import { ServiceAccount } from "../../service/ServiceAccount.ts";
import { Connection } from "../../connection/Connection.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { actions, status } from "../SandboxMachine.ts";
import { readRecord, type SandboxRecord } from "../SandboxRecord.ts";
import { type ActingMember, Actor, SandboxStore } from "../SandboxStore.ts";
import * as tables from "../schema.ts";
import { SandboxObserve, SandboxObserveJob, sandboxObservationQueueOf } from "../messages.ts";
import type { TranslatedProviderEvent } from "../../connection/provider/ProviderClient.ts";

/**
 * When sbx pauses a running sandbox unless it is used before: its TTL after its last use, which
 * is at the latest when it started running.
 */
const pausesAtOf = (storedSandbox: tables.StoredSandbox, sandboxRecord: SandboxRecord) => {
  if (sandboxRecord.state !== SandboxStates.Running) return null;
  const lastUse = storedSandbox.lastActiveAt ?? storedSandbox.updatedAt;
  return new Date(lastUse.getTime() + storedSandbox.idleTimeoutMinutes * 60_000);
};

/** A plain sandbox has no checkout, so its agent and editors work in its home folder. */
const checkoutPathOrHome = (repositoryName: string | null) => {
  if (repositoryName === null) return SANDBOX_HOME;
  return checkoutPathOf(repositoryName);
};

/** A start on its way, or one whose app or workspace failed. */
const isStart = Schema.is(
  Schema.Literals([
    SandboxStatuses.Creating,
    SandboxStatuses.Starting,
    SandboxStatuses.Restarting,
    SandboxStatuses.ApplicationFailed,
    SandboxStatuses.Unprepared,
  ]),
);

/**
 * The row keeps the last start's step, which says nothing once that start is over, unless it
 * failed there. A VM that disappears later is `failed` too, but at no step.
 */
const startProgressOf = (
  { startStep, startStepAt, startCopiedPercent }: tables.StoredSandbox,
  sandboxRecord: SandboxRecord,
) => {
  const startFailed = Schema.is(OperationFailed)(sandboxRecord.stateDetail);
  if (!isStart(status(sandboxRecord)) && !startFailed) return null;
  if (startStep === null || startStepAt === null) return null;
  return { step: startStep, since: startStepAt, copiedPercent: startCopiedPercent };
};

const sandboxDetailsOf = (
  storedSandbox: tables.StoredSandbox,
  sandboxRecord: SandboxRecord,
  previews: SandboxDetails["previews"],
  /** None for a plain sandbox, which has no checkout and works in its home folder. */
  repositoryName: string | null,
  providerId: ProviderId,
  agentVendorId: AgentVendorId | null,
): SandboxDetails => ({
  agentVendorId,
  previews,
  name: storedSandbox.name,
  sshHost: storedSandbox.sshHost,
  sshUser: LOGIN_USERS[providerId],
  checkoutPath: checkoutPathOrHome(repositoryName),
  idleTimeoutMinutes: storedSandbox.idleTimeoutMinutes,
  pausesAt: pausesAtOf(storedSandbox, sandboxRecord),
  id: storedSandbox.id,
  repositoryId: storedSandbox.repositoryId,
  branch: storedSandbox.branch,
  connectionId: storedSandbox.connectionId,
  state: sandboxRecord.state,
  status: status(sandboxRecord),
  applicationState: sandboxRecord.applicationState,
  applicationDetail: sandboxRecord.applicationDetail,
  stateDetail: sandboxRecord.stateDetail,
  startProgress: startProgressOf(storedSandbox, sandboxRecord),
  actions: actions(sandboxRecord),
  createdByUserId: storedSandbox.createdByUserId,
  pullRequestNumber: storedSandbox.pullRequestNumber,
  createdAt: storedSandbox.createdAt,
});

/** A paused, failed or departing sandbox's VM runs nothing that needs GitHub. */
const isStateWithoutGitHub = Schema.is(
  Schema.Literals([
    SandboxStates.Paused,
    SandboxStates.Pausing,
    SandboxStates.Failed,
    SandboxStates.Deleting,
  ]),
);

/** What a person asks of their sandboxes: each write that starts an operation stores its `SandboxRun`. */
export class Sandbox extends Context.Service<Sandbox>()("@sbx/server/sandbox/api/Sandbox", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const connection = yield* Connection;
    const repository = yield* Repository;
    const sandboxStore = yield* SandboxStore;
    const outbox = yield* Outbox;
    const { previewUrl } = yield* ServerConfig;
    const github = yield* GitHub;
    const serviceAccount = yield* ServiceAccount;

    const readRepository = Effect.fnUntraced(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId | null,
    ) {
      if (repositoryId === null) return { sbxYaml: null, repositoryName: null };
      const [sandboxRepository, repositoryRecipe] = yield* Effect.all(
        [
          repository.get(organizationId, repositoryId),
          repository.recipe(organizationId, repositoryId),
        ],
        { concurrency: 2 },
      ).pipe(Effect.orDie);
      return { sbxYaml: repositoryRecipe.sbxYaml, repositoryName: sandboxRepository.name };
    });

    // A plain sandbox serves no previews, rather than the starter recipe's.
    const previewsOf = (storedSandbox: tables.StoredSandbox, sbxYaml: string | null) => {
      if (storedSandbox.repositoryId === null) return [];
      return sandboxPreviewsOf(previewUrl, storedSandbox.id, sbxYaml);
    };

    const detailsOf = Effect.fnUntraced(function* (
      storedSandbox: tables.StoredSandbox,
      {
        sbxYaml,
        repositoryName,
        providerId,
        agentVendorId,
      }: {
        readonly sbxYaml: string | null;
        readonly repositoryName: string | null;
        readonly providerId: ProviderId;
        readonly agentVendorId: AgentVendorId | null;
      },
    ) {
      const sandboxRecord = yield* readRecord(storedSandbox);
      return sandboxDetailsOf(
        storedSandbox,
        sandboxRecord,
        previewsOf(storedSandbox, sbxYaml),
        repositoryName,
        providerId,
        agentVendorId,
      );
    });

    const readSandboxDetails = Effect.fnUntraced(function* (storedSandbox: tables.StoredSandbox) {
      const [sandboxConnection] = yield* database
        .select({ providerId: connections.providerId, agentVendorId: agentAccounts.vendorId })
        .from(tables.sandboxes)
        .innerJoin(connections, eq(connections.id, tables.sandboxes.connectionId))
        .leftJoin(agentSessions, eq(agentSessions.sandboxId, tables.sandboxes.id))
        .leftJoin(agentAccounts, eq(agentAccounts.id, agentSessions.agentAccountId))
        .where(eq(tables.sandboxes.id, storedSandbox.id))
        .pipe(Effect.orDie);
      if (sandboxConnection === undefined) {
        return yield* Effect.die(new Error("A sandbox's connection stays while it has sandboxes"));
      }
      return yield* detailsOf(storedSandbox, {
        ...(yield* readRepository(storedSandbox.organizationId, storedSandbox.repositoryId)),
        providerId: sandboxConnection.providerId,
        agentVendorId: sandboxConnection.agentVendorId,
      });
    });

    const list = Effect.fn("Sandbox.list")(function* (organizationId: OrganizationId) {
      const organizationSandboxes = yield* database
        .select({
          sandbox: tables.sandboxes,
          sbxYaml: recipes.sbxYaml,
          repositoryName: sql<string | null>`${repositories.name}`,
          providerId: connections.providerId,
          agentVendorId: agentAccounts.vendorId,
        })
        .from(tables.sandboxes)
        .leftJoin(repositories, eq(repositories.id, tables.sandboxes.repositoryId))
        .innerJoin(connections, eq(connections.id, tables.sandboxes.connectionId))
        .leftJoin(agentSessions, eq(agentSessions.sandboxId, tables.sandboxes.id))
        .leftJoin(agentAccounts, eq(agentAccounts.id, agentSessions.agentAccountId))
        .leftJoin(recipes, eq(recipes.repositoryId, tables.sandboxes.repositoryId))
        .where(eq(tables.sandboxes.organizationId, organizationId))
        .orderBy(desc(tables.sandboxes.createdAt))
        .pipe(Effect.orDie);
      return yield* Effect.forEach(organizationSandboxes, ({ sandbox, ...sandboxRepository }) =>
        detailsOf(sandbox, sandboxRepository),
      );
    });

    const get = Effect.fn("Sandbox.get")(function* (
      organizationId: OrganizationId,
      sandboxId: SandboxId,
    ) {
      return yield* readSandboxDetails(yield* sandboxStore.findOne(sandboxId, organizationId));
    });

    const history = Effect.fn("Sandbox.history")(function* (
      organizationId: OrganizationId,
      sandboxId: SandboxId,
    ) {
      const sandboxHistory = yield* database
        .select({
          type: tables.sandboxEvents.type,
          fromState: tables.sandboxEvents.fromState,
          toState: tables.sandboxEvents.toState,
          operationId: tables.sandboxEvents.operationId,
          revision: tables.sandboxEvents.revision,
          actorUserId: tables.sandboxEvents.actorUserId,
          providerEventId: tables.sandboxEvents.providerEventId,
          detail: tables.sandboxEvents.detail,
          createdAt: tables.sandboxEvents.createdAt,
        })
        .from(tables.sandboxEvents)
        .where(
          and(
            eq(tables.sandboxEvents.sandboxId, sandboxId),
            eq(tables.sandboxEvents.organizationId, organizationId),
          ),
        )
        .orderBy(asc(tables.sandboxEvents.revision))
        .pipe(Effect.orDie);
      if (sandboxHistory.length === 0) {
        return yield* new SandboxNotFound({ message: "There is no such sandbox." });
      }
      return sandboxHistory;
    });

    /**
     * Refuses while the repository's recipe names a service nobody connected: the app would fail at
     * once, before anyone could connect it. An agent's session and a pull request start anyway,
     * since their sandbox is of use without its app.
     */
    const requireServices = Effect.fn("Sandbox.requireServices")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
    ) {
      const { sbxYaml } = yield* repository.recipe(organizationId, repositoryId);
      yield* serviceAccount.requireAccounts(
        organizationId,
        Object.values(recipeServicesOf(sbxYaml)),
      );
    });

    /** On the repository's connection; a repository not connected yet gets none. */
    const create = Effect.fn("Sandbox.create")(function* ({
      organizationId,
      userId,
      repositoryId,
      branch,
      name,
      timeZone,
      idleTimeoutMinutes,
    }: {
      readonly organizationId: OrganizationId;
      readonly userId: UserId;
      readonly repositoryId: RepositoryId;
      /** None for the repository's default branch. */
      readonly branch: string | null;
      /** None to name it after its branch and when it started, in `timeZone` or else in UTC. */
      readonly name?: string | undefined;
      readonly timeZone?: string | undefined;
      readonly idleTimeoutMinutes: IdleTimeoutMinutes;
    }) {
      const sandboxRepository = yield* repository.get(organizationId, repositoryId);
      if (sandboxRepository.connectionId === null) {
        return yield* new NoConnection({
          providerId: null,
          message: "The repository isn't connected yet. Choose the connection it runs on.",
        });
      }
      const { id: connectionId, providerId } = yield* connection.connectionForNewSandbox(
        organizationId,
        sandboxRepository.connectionId,
      );
      const createdSandbox = yield* sandboxStore.insertSandbox({
        organizationId,
        repositoryId,
        connectionId,
        repositoryName: sandboxRepository.name,
        branch: branch ?? sandboxRepository.defaultBranch,
        name,
        timeZone,
        idleTimeoutMinutes,
        createdByUserId: userId,
        pullRequest: null,
      });
      if (Option.isNone(createdSandbox)) {
        return yield* Effect.die(new Error("Only a pull request's sandbox can be there already"));
      }
      return yield* detailsOf(createdSandbox.value, {
        sbxYaml: (yield* repository.recipe(organizationId, repositoryId).pipe(Effect.orDie))
          .sbxYaml,
        repositoryName: sandboxRepository.name,
        providerId,
        agentVendorId: null,
      });
    });

    /**
     * A plain sandbox, for an agent's session whose repository sbx doesn't know: the base image on
     * the organization's default connection, and nothing of sbx's in it.
     */
    const createPlain = Effect.fn("Sandbox.createPlain")(function* ({
      organizationId,
      userId,
      idleTimeoutMinutes,
    }: {
      readonly organizationId: OrganizationId;
      readonly userId: UserId;
      readonly idleTimeoutMinutes: IdleTimeoutMinutes;
    }) {
      const { id: connectionId, providerId } =
        yield* connection.defaultConnectionForNewSandbox(organizationId);
      const createdSandbox = yield* sandboxStore.insertSandbox({
        organizationId,
        repositoryId: null,
        connectionId,
        repositoryName: null,
        branch: null,
        idleTimeoutMinutes,
        createdByUserId: userId,
        pullRequest: null,
      });
      if (Option.isNone(createdSandbox)) {
        return yield* Effect.die(new Error("Only a pull request's sandbox can be there already"));
      }
      return yield* detailsOf(createdSandbox.value, {
        sbxYaml: null,
        repositoryName: null,
        providerId,
        agentVendorId: null,
      });
    });

    const act = Effect.fn("Sandbox.act")(function* ({
      organizationId,
      sandboxId,
      action,
      actingMember,
    }: {
      readonly organizationId: OrganizationId;
      readonly sandboxId: SandboxId;
      readonly action: SandboxAction;
      readonly actingMember: ActingMember;
    }) {
      yield* sandboxStore.findActedOn(sandboxId, organizationId, actingMember);
      const actor = Actor.Person({ userId: actingMember.userId });
      const actedSandbox = yield* sandboxStore
        .applyAction({ organizationId, sandboxId, action, actor })
        .pipe(
          Effect.catchTags({
            CommandNotAllowed: ({ state }) =>
              Effect.fail(
                new SandboxActionNotAllowed({
                  action,
                  state,
                  message: `A sandbox that is ${state} can't ${action}.`,
                }),
              ),
            ObservationOutdated: Effect.die,
          }),
        );
      return yield* readSandboxDetails(actedSandbox);
    });

    /**
     * Only stores the event for the sandbox its label names, or that points at its
     * VM. A failure to store it is a defect (500), so the provider sends it again.
     */
    const receiveProviderEvent = Effect.fn("Sandbox.receiveProviderEvent")(function* (input: {
      readonly organizationId: OrganizationId;
      readonly connectionId: ConnectionId;
      readonly webhookId: WebhookId;
      readonly providerSandboxEvent: TranslatedProviderEvent;
    }) {
      const { organizationId, connectionId, webhookId, providerSandboxEvent } = input;
      // The sandbox the event's label names, or, for a payload without labels, the one that
      // points at the VM; either way only this connection's.
      let namedSandbox = eq(tables.sandboxes.externalId, providerSandboxEvent.externalId);
      if (providerSandboxEvent.sandboxId !== null) {
        namedSandbox = eq(tables.sandboxes.id, providerSandboxEvent.sandboxId);
      }
      const [storedSandbox] = yield* database
        .select({ id: tables.sandboxes.id })
        .from(tables.sandboxes)
        .where(
          and(
            namedSandbox,
            eq(tables.sandboxes.organizationId, organizationId),
            eq(tables.sandboxes.connectionId, connectionId),
          ),
        );
      if (storedSandbox === undefined) return;
      yield* outbox.enqueue(SandboxObserveJob, {
        queue: sandboxObservationQueueOf(storedSandbox.id),
        organizationId,
        deduplicationKey: `${webhookId}:${providerSandboxEvent.eventId}`,
        payload: SandboxObserve.make({
          sandboxId: storedSandbox.id,
          externalId: providerSandboxEvent.externalId,
          providerEventId: providerSandboxEvent.eventId,
        }),
      });
    }, Effect.orDie);

    /** Its TTL from now on; a running sandbox's pause moves with it. */
    const changeIdleTimeout = Effect.fn("Sandbox.changeIdleTimeout")(function* (
      organizationId: OrganizationId,
      sandboxId: SandboxId,
      idleTimeoutMinutes: IdleTimeoutMinutes,
      actingMember: ActingMember,
    ) {
      yield* sandboxStore.findActedOn(sandboxId, organizationId, actingMember);
      const [changedSandbox] = yield* database
        .update(tables.sandboxes)
        .set({ idleTimeoutMinutes })
        .where(
          and(
            eq(tables.sandboxes.id, sandboxId),
            eq(tables.sandboxes.organizationId, organizationId),
          ),
        )
        .returning()
        .pipe(Effect.orDie);
      if (changedSandbox === undefined) {
        return yield* new SandboxNotFound({ message: "There is no such sandbox." });
      }
      return yield* readSandboxDetails(changedSandbox);
    });

    const credentialRefused = new SandboxCredentialRefused({
      message: "sbx made no such sandbox credential, or its sandbox is gone.",
    });

    /**
     * For the VM that holds the credential, while it runs from the start that wrote it: a copy
     * taken out of the VM stops working at the sandbox's next pause, resume or restart.
     */
    const githubAccess = Effect.fn("Sandbox.githubAccess")(function* (authorization: string) {
      const sandboxId = yield* sandboxStore.credentialSandboxId(authorization);
      const [credentialSandbox] = yield* database
        .select({
          state: tables.sandboxes.state,
          createdByUserId: tables.sandboxes.createdByUserId,
          creatorMemberId: members.id,
          owner: repositories.owner,
          name: repositories.name,
          githubId: repositories.githubId,
          githubInstallationId: repositories.githubInstallationId,
        })
        .from(tables.sandboxes)
        .innerJoin(repositories, eq(repositories.id, tables.sandboxes.repositoryId))
        .leftJoin(
          members,
          and(
            eq(members.organizationId, tables.sandboxes.organizationId),
            eq(members.userId, tables.sandboxes.createdByUserId),
          ),
        )
        .where(eq(tables.sandboxes.id, sandboxId))
        .pipe(Effect.orDie);
      if (credentialSandbox === undefined || isStateWithoutGitHub(credentialSandbox.state)) {
        return yield* credentialRefused;
      }
      // Whoever changes the recipe reads what the VM holds, so a person's token stays theirs only
      // while they are in the team.
      if (
        credentialSandbox.createdByUserId !== null &&
        credentialSandbox.creatorMemberId === null
      ) {
        return yield* github.readOnlyAccess(
          credentialSandbox,
          `This sandbox reads ${fullNameOf(credentialSandbox)} and can't push: the person who created it is no longer in this team.`,
        );
      }
      return yield* github.sandboxAccess(credentialSandbox.createdByUserId, credentialSandbox);
    });

    return {
      list,
      createPlain,
      get,
      history,
      requireServices,
      create,
      act,
      changeIdleTimeout,
      receiveProviderEvent,
      githubAccess,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(SandboxStore.layer),
    Layer.provide(Repository.layer),
    Layer.provide(GitHub.layer),
    Layer.provide(Database.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(ServerConfig.layer),
    Layer.provide(ServiceAccount.layer),
  );
}
