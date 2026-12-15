import {
  type ConnectionId,
  type RepositoryId,
  SandboxActionNotAllowed,
  SandboxCredentialRefused,
  SandboxNotFound,
  NoConnection,
  type OrganizationId,
  type SandboxAction,
  type SandboxDetails,
  type SandboxId,
  type IdleTimeoutMinutes,
  LOGIN_USERS,
  type ProviderId,
  SandboxStates,
  sshHostOf,
  checkoutPathOf,
  type UserId,
  type WebhookId,
} from "@sbx/contract";
import { and, asc, desc, eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { connections } from "../../connection/schema.ts";
import { Database } from "../../database/Database.ts";
import { GitHub } from "../../github/GitHub.ts";
import { sandboxPreviewsOf } from "../../preview/previewAddress.ts";
import { Repository } from "../../repository/Repository.ts";
import { recipes, repositories } from "../../repository/schema.ts";
import { ServerConfig } from "../../ServerConfig.ts";
import { Connection } from "../../connection/Connection.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { actions, status } from "../SandboxMachine.ts";
import { readRecord, type SandboxRecord } from "../SandboxRecord.ts";
import { type Actor, SandboxStore } from "../SandboxStore.ts";
import * as tables from "../schema.ts";
import { SandboxCredential } from "../SandboxCredential.ts";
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

const sandboxDetailsOf = (
  storedSandbox: tables.StoredSandbox,
  sandboxRecord: SandboxRecord,
  previews: SandboxDetails["previews"],
  repositoryName: string,
  providerId: ProviderId,
): SandboxDetails => ({
  previews,
  sshHost: sshHostOf(repositoryName, storedSandbox.branch, storedSandbox.id),
  sshUser: LOGIN_USERS[providerId],
  checkoutPath: checkoutPathOf(repositoryName),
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
  actions: actions(sandboxRecord),
  createdByUserId: storedSandbox.createdByUserId,
  pullRequestNumber: storedSandbox.pullRequestNumber,
  createdAt: storedSandbox.createdAt,
});

/** What a person asks of their sandboxes: each write that starts an operation stores its `SandboxRun`. */
export class Sandbox extends Context.Service<Sandbox>()("@sbx/server/sandbox/api/Sandbox", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const connection = yield* Connection;
    const repository = yield* Repository;
    const sandboxStore = yield* SandboxStore;
    const outbox = yield* Outbox;
    const { previewUrl } = yield* ServerConfig;
    const sandboxCredential = yield* SandboxCredential;
    const github = yield* GitHub;

    const readRepository = Effect.fnUntraced(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
    ) {
      const [sandboxRepository, repositoryRecipe] = yield* Effect.all(
        [
          repository.get(organizationId, repositoryId),
          repository.recipe(organizationId, repositoryId),
        ],
        { concurrency: 2 },
      ).pipe(Effect.orDie);
      return { sbxYaml: repositoryRecipe.sbxYaml, repositoryName: sandboxRepository.name };
    });

    const detailsOf = Effect.fnUntraced(function* (
      storedSandbox: tables.StoredSandbox,
      {
        sbxYaml,
        repositoryName,
        providerId,
      }: {
        readonly sbxYaml: string | null;
        readonly repositoryName: string;
        readonly providerId: ProviderId;
      },
    ) {
      const sandboxRecord = yield* readRecord(storedSandbox);
      return sandboxDetailsOf(
        storedSandbox,
        sandboxRecord,
        sandboxPreviewsOf(previewUrl, storedSandbox.id, sbxYaml),
        repositoryName,
        providerId,
      );
    });

    const readSandboxDetails = Effect.fnUntraced(function* (storedSandbox: tables.StoredSandbox) {
      const [sandboxConnection] = yield* database
        .select({ providerId: connections.providerId })
        .from(tables.sandboxes)
        .innerJoin(connections, eq(connections.id, tables.sandboxes.connectionId))
        .where(eq(tables.sandboxes.id, storedSandbox.id))
        .pipe(Effect.orDie);
      if (sandboxConnection === undefined) {
        return yield* Effect.die(new Error("A sandbox's connection stays while it has sandboxes"));
      }
      return yield* detailsOf(storedSandbox, {
        ...(yield* readRepository(storedSandbox.organizationId, storedSandbox.repositoryId)),
        providerId: sandboxConnection.providerId,
      });
    });

    const list = Effect.fn("Sandbox.list")(function* (organizationId: OrganizationId) {
      const organizationSandboxes = yield* database
        .select({
          sandbox: tables.sandboxes,
          sbxYaml: recipes.sbxYaml,
          repositoryName: repositories.name,
          providerId: connections.providerId,
        })
        .from(tables.sandboxes)
        .innerJoin(repositories, eq(repositories.id, tables.sandboxes.repositoryId))
        .innerJoin(connections, eq(connections.id, tables.sandboxes.connectionId))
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

    /** On the repository's connection; a repository not connected yet gets none. */
    const create = Effect.fn("Sandbox.create")(function* ({
      organizationId,
      userId,
      repositoryId,
      branch,
      idleTimeoutMinutes,
    }: {
      readonly organizationId: OrganizationId;
      readonly userId: UserId;
      readonly repositoryId: RepositoryId;
      /** None for the repository's default branch. */
      readonly branch: string | null;
      readonly idleTimeoutMinutes: IdleTimeoutMinutes;
    }) {
      const sandboxRepository = yield* repository.get(organizationId, repositoryId);
      if (sandboxRepository.connectionId === null) {
        return yield* new NoConnection({
          providerId: null,
          message: "The repository isn't connected yet; choose the connection it runs on.",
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
        branch: branch ?? sandboxRepository.defaultBranch,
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
      });
    });

    /** A person's action on their sandbox. */
    const act = Effect.fn("Sandbox.act")(function* ({
      organizationId,
      sandboxId,
      action,
      actor,
    }: {
      readonly organizationId: OrganizationId;
      readonly sandboxId: SandboxId;
      readonly action: SandboxAction;
      readonly actor: Actor;
    }) {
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
    ) {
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

    /** For the VM that holds the credential, while its sandbox exists and isn't being deleted. */
    const githubAccess = Effect.fn("Sandbox.githubAccess")(function* (authorization: string) {
      const sandboxId = sandboxCredential.sandboxOf(authorization.replace(/^Bearer /u, ""));
      if (sandboxId === null) return yield* credentialRefused;
      const [credentialSandbox] = yield* database
        .select({
          state: tables.sandboxes.state,
          createdByUserId: tables.sandboxes.createdByUserId,
          owner: repositories.owner,
          name: repositories.name,
          githubId: repositories.githubId,
          githubInstallationId: repositories.githubInstallationId,
        })
        .from(tables.sandboxes)
        .innerJoin(repositories, eq(repositories.id, tables.sandboxes.repositoryId))
        .where(eq(tables.sandboxes.id, sandboxId))
        .pipe(Effect.orDie);
      if (credentialSandbox === undefined || credentialSandbox.state === SandboxStates.Deleting) {
        return yield* credentialRefused;
      }
      return yield* github.sandboxAccess(credentialSandbox.createdByUserId, credentialSandbox);
    });

    return {
      list,
      get,
      history,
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
    Layer.provide(SandboxCredential.layer),
    Layer.provide(GitHub.layer),
    Layer.provide(Database.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(ServerConfig.layer),
  );
}
