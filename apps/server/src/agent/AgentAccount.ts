import {
  type AddAgentAccount,
  AgentAccountAlreadyAdded,
  AgentAccountId,
  AgentAccountKeyRejected,
  AgentAccountNotFound,
  AgentVendorId,
  type ControllerReport,
  ControllersKeyRefused,
  ControllerStates,
  KeyStatuses,
  newId,
  type OrganizationId,
  type RepositoryId,
  type UserId,
} from "@sbx/contract";
import { and, asc, eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { members } from "../auth/schema.ts";
import { Database } from "../database/Database.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { Repository } from "../repository/Repository.ts";
import { organizationSecretPath, SecretName } from "../secret/fields.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { dispatchKeyOf } from "./dispatchKeyOf.ts";
import { AgentControllerSync, AgentControllerSyncJob, agentControllerQueueOf } from "./messages.ts";
import { agentRunnerOf } from "./runner/agentRunnerOf.ts";
import { agentAccounts } from "./schema.ts";

const keySecretOf = (organizationId: OrganizationId, agentAccountId: AgentAccountId) =>
  [organizationSecretPath(organizationId), SecretName.make(agentAccountId)] as const;

const keyStatusOf = (controllerReport: ControllerReport) => {
  switch (controllerReport.state) {
    case ControllerStates.Connected:
      return { keyStatus: KeyStatuses.Accepted, controllerProblem: null };
    case ControllerStates.Refused:
      return { keyStatus: KeyStatuses.Rejected, controllerProblem: controllerReport.reason };
    case ControllerStates.Failing:
      return { keyStatus: KeyStatuses.Unchecked, controllerProblem: controllerReport.reason };
  }
};

/** Its vendor's name, and the session types of the organization's repositories. */
const withVendor = <Account extends { readonly vendorId: AgentVendorId }>(
  account: Account,
  organizationRepositories: ReadonlyArray<{
    readonly id: RepositoryId;
    readonly owner: string;
    readonly name: string;
  }>,
) => {
  const runner = agentRunnerOf(account.vendorId);
  return {
    ...account,
    vendorName: runner.name,
    sessionTypes: organizationRepositories.map((typedRepository) => ({
      name: runner.sessionTypeOf(typedRepository),
      repositoryId: typedRepository.id,
      repositoryFullName: `${typedRepository.owner}/${typedRepository.name}`,
    })),
  };
};

export class AgentAccount extends Context.Service<AgentAccount>()(
  "@sbx/server/agent/AgentAccount",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const secretStore = yield* SecretStore;
      const { controllersKey } = yield* ServerConfig;
      const repository = yield* Repository;
      const outbox = yield* Outbox;

      const syncController = (agentAccountId: AgentAccountId, deduplicationKey: string) =>
        outbox.enqueue(AgentControllerSyncJob, {
          queue: agentControllerQueueOf(agentAccountId),
          deduplicationKey,
          // The hourly reconcile and the controller's own check catch up a sync that kept failing.
          organizationId: null,
          payload: AgentControllerSync.make({ agentAccountId }),
        });

      const vendors = AgentVendorId.literals.map((vendorId) => {
        const { name, keyLabel, keyHelp, keyUrl, sessionTypeLabel, sessionTypeHelp } =
          agentRunnerOf(vendorId);
        return { id: vendorId, name, keyLabel, keyHelp, keyUrl, sessionTypeLabel, sessionTypeHelp };
      });

      const accountColumns = {
        id: agentAccounts.id,
        vendorId: agentAccounts.vendorId,
        keyStatus: agentAccounts.keyStatus,
        controllerProblem: agentAccounts.controllerProblem,
        reportedAt: agentAccounts.reportedAt,
        createdAt: agentAccounts.createdAt,
      };

      const list = Effect.fn("AgentAccount.list")(function* (
        organizationId: OrganizationId,
        userId: UserId,
      ) {
        const ownAccounts = yield* database
          .select(accountColumns)
          .from(agentAccounts)
          .where(
            and(eq(agentAccounts.organizationId, organizationId), eq(agentAccounts.userId, userId)),
          )
          .orderBy(asc(agentAccounts.createdAt))
          .pipe(Effect.orDie);
        if (ownAccounts.length === 0) return [];
        const organizationRepositories = yield* repository.list(organizationId);
        return ownAccounts.map((ownAccount) => withVendor(ownAccount, organizationRepositories));
      });

      const add = Effect.fn("AgentAccount.add")(function* (
        organizationId: OrganizationId,
        userId: UserId,
        addAgentAccount: AddAgentAccount,
      ) {
        const { vendorId, key } = addAgentAccount;
        const runner = agentRunnerOf(vendorId);
        const keyRefusal = runner.keyRefusal(key);
        if (keyRefusal !== undefined) {
          return yield* new AgentAccountKeyRejected({ vendorId, message: keyRefusal });
        }
        const agentAccountId = yield* Schema.decodeEffect(AgentAccountId)(
          newId("agent_account"),
        ).pipe(Effect.orDie);
        // The row before the key, as for connections: an account whose key didn't get saved shows,
        // and can be removed; a saved key without its account would be invisible.
        const [insertedAccount] = yield* Effect.gen(function* () {
          const insertedAccounts = yield* database
            .insert(agentAccounts)
            .values({ id: agentAccountId, organizationId, userId, vendorId })
            .onConflictDoNothing()
            .returning(accountColumns)
            .pipe(Effect.orDie);
          if (insertedAccounts.length > 0) yield* syncController(agentAccountId, "added");
          return insertedAccounts;
        }).pipe(outbox.withTransaction);
        if (insertedAccount === undefined) {
          return yield* new AgentAccountAlreadyAdded({
            vendorId,
            message: `You already have a ${runner.name} account here; remove it to add another.`,
          });
        }
        yield* secretStore
          .create(...keySecretOf(organizationId, agentAccountId), key)
          .pipe(Effect.orDie);
        return withVendor(insertedAccount, yield* repository.list(organizationId));
      });

      const remove = Effect.fn("AgentAccount.remove")(function* (
        organizationId: OrganizationId,
        userId: UserId,
        agentAccountId: AgentAccountId,
      ) {
        const ownAccounts = yield* list(organizationId, userId);
        if (!ownAccounts.some(({ id }) => id === agentAccountId)) {
          return yield* new AgentAccountNotFound({ message: "You have no such agent account." });
        }
        // The key before the row, for the same reason `add` saves the row first.
        yield* secretStore
          .delete(...keySecretOf(organizationId, agentAccountId))
          .pipe(Effect.orDie);
        yield* Effect.gen(function* () {
          yield* database
            .delete(agentAccounts)
            .where(eq(agentAccounts.id, agentAccountId))
            .pipe(Effect.orDie);
          yield* syncController(agentAccountId, "removed");
        }).pipe(outbox.withTransaction);
      });

      const activeMember = and(
        eq(members.organizationId, agentAccounts.organizationId),
        eq(members.userId, agentAccounts.userId),
      );
      const accountsToRun = database
        .select({ agentAccountId: agentAccounts.id, vendorId: agentAccounts.vendorId })
        .from(agentAccounts)
        .innerJoin(members, activeMember)
        .orderBy(asc(agentAccounts.createdAt))
        .pipe(Effect.orDie);

      // A member can leave between discovery and launch, or while a controller still has its dispatch key.
      const activeAccount = Effect.fn("AgentAccount.activeAccount")(function* (
        agentAccountId: AgentAccountId,
      ) {
        const [account] = yield* database
          .select({
            id: agentAccounts.id,
            organizationId: agentAccounts.organizationId,
            userId: agentAccounts.userId,
            vendorId: agentAccounts.vendorId,
          })
          .from(agentAccounts)
          .innerJoin(members, activeMember)
          .where(eq(agentAccounts.id, agentAccountId))
          .pipe(Effect.orDie);
        if (!account)
          return yield* new AgentAccountNotFound({ message: "This account is no longer active." });
        return account;
      });

      const reconcileControllers = Effect.fn("AgentAccount.reconcileControllers")(function* () {
        const reconcileId = newId("reconcile");
        yield* Effect.forEach(
          yield* accountsToRun,
          ({ agentAccountId }) => syncController(agentAccountId, reconcileId),
          { discard: true },
        );
      });

      /** None once the account is removed or its member left; the controller asks for its key itself. */
      const controllerToRun = Effect.fn("AgentAccount.controllerToRun")(function* (
        agentAccountId: AgentAccountId,
      ) {
        const account = yield* Effect.option(activeAccount(agentAccountId));
        return Option.map(account, ({ vendorId }) => ({
          vendorId,
          dispatchKey: dispatchKeyOf(controllersKey, agentAccountId),
        }));
      });

      const credentials = Effect.fn("AgentAccount.credentials")(function* (
        agentAccountId: AgentAccountId,
      ) {
        const account = yield* activeAccount(agentAccountId);
        const key = yield* secretStore
          .get(...keySecretOf(account.organizationId, agentAccountId))
          .pipe(Effect.orDie);
        if (Option.isNone(key))
          return yield* new AgentAccountNotFound({
            message: "The agent account's key is gone; add it again.",
          });
        return {
          key: key.value,
          dispatchKey: dispatchKeyOf(controllersKey, agentAccountId),
        };
      });

      const recordReports = Effect.fn("AgentAccount.recordReports")(function* (
        controllerReports: ReadonlyArray<ControllerReport>,
      ) {
        const reportedAt = new Date();
        yield* Effect.forEach(
          controllerReports,
          (controllerReport) =>
            database
              .update(agentAccounts)
              .set({ ...keyStatusOf(controllerReport), reportedAt })
              .where(eq(agentAccounts.id, controllerReport.agentAccountId))
              .pipe(Effect.orDie),
          { concurrency: 5, discard: true },
        );
      });

      const recordAccountReports = Effect.fn("AgentAccount.recordAccountReports")(function* (
        agentAccountId: AgentAccountId,
        controllerReports: ReadonlyArray<ControllerReport>,
      ) {
        if (
          controllerReports.some(
            (controllerReport) => controllerReport.agentAccountId !== agentAccountId,
          )
        ) {
          return yield* new ControllersKeyRefused({
            message: "A controller can only report on its own agent account.",
          });
        }
        yield* recordReports(controllerReports);
      });

      return {
        vendors,
        list,
        add,
        remove,
        accountsToRun,
        activeAccount,
        reconcileControllers,
        controllerToRun,
        credentials,
        recordReports,
        recordAccountReports,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Repository.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(ServerConfig.layer),
  );
}
