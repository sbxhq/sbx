import {
  type AddAgentAccount,
  AGENT_ACCOUNT_OWNERS,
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
  fullNameOf,
} from "@sbx/contract";
import { and, asc, eq, isNotNull, isNull, or } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { members } from "../auth/schema.ts";
import { BillingPlan } from "../billing/BillingPlan.ts";
import { Database } from "../database/Database.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { Repository } from "../repository/Repository.ts";
import type { ActingMember } from "../sandbox/SandboxStore.ts";
import { organizationSecretPath, SecretName } from "../secret/fields.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { accountUserOf } from "./accountUserOf.ts";
import { AgentLink } from "./AgentLink.ts";
import { dispatchKeyOf } from "./dispatchKeyOf.ts";
import { AgentControllerSync, AgentControllerSyncJob, agentControllerQueueOf } from "./messages.ts";
import type { AgentRunner } from "./runner/AgentRunner.ts";
import { agentRunnerOf } from "./runner/agentRunnerOf.ts";
import { agentAccounts } from "./schema.ts";

const keySecretOf = (organizationId: OrganizationId, agentAccountId: AgentAccountId) =>
  [organizationSecretPath(organizationId), SecretName.make(agentAccountId)] as const;

/** A person's accounts everywhere, or only in one organization they leave; or an organization's. */
type AccountHolder =
  | { readonly userId: UserId; readonly organizationId?: OrganizationId }
  | { readonly organizationId: OrganizationId };

const accountsHeldBy = (accountHolder: AccountHolder) => {
  if (!("userId" in accountHolder)) {
    return eq(agentAccounts.organizationId, accountHolder.organizationId);
  }
  const heldByPerson = eq(agentAccounts.userId, accountHolder.userId);
  if (accountHolder.organizationId === undefined) return heldByPerson;
  return and(heldByPerson, eq(agentAccounts.organizationId, accountHolder.organizationId));
};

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

/** How to make the vendor's key, as sentences for the terminal. */
const keyHelpOf = (agentRunner: AgentRunner) => {
  if (agentRunner.keyNote === null) return `${agentRunner.keyStep}.`;
  return `${agentRunner.keyStep}. ${agentRunner.keyNote}`;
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
    owner: AGENT_ACCOUNT_OWNERS[account.vendorId],
    sessionTypes: organizationRepositories.map((typedRepository) => ({
      name: runner.sessionTypeOf(typedRepository),
      repositoryId: typedRepository.id,
      repositoryFullName: fullNameOf(typedRepository),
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
      const billingPlan = yield* BillingPlan;
      const agentLink = yield* AgentLink;

      const syncController = (agentAccountId: AgentAccountId, deduplicationKey: string) =>
        outbox.enqueue(AgentControllerSyncJob, {
          queue: agentControllerQueueOf(agentAccountId),
          deduplicationKey,
          // The hourly reconcile and the controller's own check catch up a sync that kept failing.
          organizationId: null,
          payload: AgentControllerSync.make({ agentAccountId }),
        });

      const vendors = Effect.fn("AgentAccount.vendors")(function* (organizationId: OrganizationId) {
        const organizationRepositories = yield* repository.list(organizationId);
        return AgentVendorId.literals.map((vendorId) => {
          const runner = agentRunnerOf(vendorId);
          const { sessionTypes } = withVendor({ vendorId }, organizationRepositories);
          return {
            id: vendorId,
            name: runner.name,
            keyLabel: runner.keyLabel,
            keyHelp: keyHelpOf(runner),
            keyUrl: runner.keyUrl,
            sessionTypeLabel: runner.sessionTypeLabel,
            sessionTypeHelp: runner.sessionTypeHelp,
            owner: AGENT_ACCOUNT_OWNERS[vendorId],
            keyStep: runner.keyStep,
            keyNote: runner.keyNote,
            sessionTypeStep: runner.sessionTypeStep,
            sessionTypes,
          };
        });
      });

      const accountColumns = {
        id: agentAccounts.id,
        vendorId: agentAccounts.vendorId,
        keyStatus: agentAccounts.keyStatus,
        controllerProblem: agentAccounts.controllerProblem,
        reportedAt: agentAccounts.reportedAt,
        createdAt: agentAccounts.createdAt,
      };

      /** The member's own accounts in the organization, and the organization's. */
      const list = Effect.fn("AgentAccount.list")(function* (
        organizationId: OrganizationId,
        userId: UserId,
      ) {
        const ownAccounts = yield* database
          .select(accountColumns)
          .from(agentAccounts)
          .where(
            and(
              eq(agentAccounts.organizationId, organizationId),
              or(eq(agentAccounts.userId, userId), isNull(agentAccounts.userId)),
            ),
          )
          .orderBy(asc(agentAccounts.createdAt))
          .pipe(Effect.orDie);
        if (ownAccounts.length === 0) return [];
        const organizationRepositories = yield* repository.list(organizationId);
        const linkedEmails = yield* agentLink.linkedEmailsOf(organizationId, userId);
        return ownAccounts.map((ownAccount) => ({
          ...withVendor(ownAccount, organizationRepositories),
          linkedEmails: linkedEmails
            .filter(({ agentAccountId }) => agentAccountId === ownAccount.id)
            .map(({ id, email }) => ({ id, email })),
        }));
      });

      const add = Effect.fn("AgentAccount.add")(function* (
        organizationId: OrganizationId,
        actingMember: ActingMember,
        addAgentAccount: AddAgentAccount,
      ) {
        const { vendorId, key } = addAgentAccount;
        const accountUserId = yield* accountUserOf(vendorId, actingMember);
        yield* billingPlan.allowFeature(organizationId, "codingAgents");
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
            .values({
              id: agentAccountId,
              organizationId,
              userId: accountUserId,
              vendorId,
            })
            .onConflictDoNothing()
            .returning(accountColumns)
            .pipe(Effect.orDie);
          if (insertedAccounts.length > 0) yield* syncController(agentAccountId, "added");
          return insertedAccounts;
        }).pipe(outbox.withTransaction);
        if (insertedAccount === undefined) {
          let message = `You already have a ${runner.name} account here; remove it to add another.`;
          if (accountUserId === null) {
            message = `This team already has a ${runner.name} account; remove it to add another.`;
          }
          return yield* new AgentAccountAlreadyAdded({ vendorId, message });
        }
        yield* secretStore
          .create(...keySecretOf(organizationId, agentAccountId), key)
          .pipe(Effect.orDie);
        return {
          ...withVendor(insertedAccount, yield* repository.list(organizationId)),
          linkedEmails: [],
        };
      });

      const remove = Effect.fn("AgentAccount.remove")(function* (
        organizationId: OrganizationId,
        actingMember: ActingMember,
        agentAccountId: AgentAccountId,
      ) {
        const listedAccounts = yield* list(organizationId, actingMember.userId);
        const removedAccount = listedAccounts.find(({ id }) => id === agentAccountId);
        if (removedAccount === undefined) {
          return yield* new AgentAccountNotFound({ message: "You have no such agent account." });
        }
        yield* accountUserOf(removedAccount.vendorId, actingMember);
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

      const accountMember = and(
        eq(members.organizationId, agentAccounts.organizationId),
        eq(members.userId, agentAccounts.userId),
      );
      /** An organization's account, or a member's whose member is still in the organization. */
      const activeOwner = or(isNull(agentAccounts.userId), isNotNull(members.userId));
      const runsAgents = (organizationId: OrganizationId) =>
        billingPlan.includes(organizationId, "codingAgents");

      /** Accounts whose owner is still there, on a plan with coding agents. */
      const accountsToRun = database
        .select({
          agentAccountId: agentAccounts.id,
          vendorId: agentAccounts.vendorId,
          organizationId: agentAccounts.organizationId,
        })
        .from(agentAccounts)
        .leftJoin(members, accountMember)
        .where(activeOwner)
        .orderBy(asc(agentAccounts.createdAt))
        .pipe(
          Effect.orDie,
          Effect.flatMap((memberAccounts) =>
            Effect.filter(memberAccounts, ({ organizationId }) => runsAgents(organizationId)),
          ),
          Effect.map((runnableAccounts) =>
            runnableAccounts.map(({ agentAccountId, vendorId }) => ({ agentAccountId, vendorId })),
          ),
        );

      const organizationsWithAccounts = database
        .selectDistinct({ organizationId: agentAccounts.organizationId })
        .from(agentAccounts)
        .pipe(
          Effect.orDie,
          Effect.map((holders) => holders.map(({ organizationId }) => organizationId)),
        );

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
          .leftJoin(members, accountMember)
          .where(and(eq(agentAccounts.id, agentAccountId), activeOwner))
          .pipe(Effect.orDie);
        if (!account)
          return yield* new AgentAccountNotFound({ message: "This account is no longer active." });
        // A controller stops, and its jobs are refused, as soon as the organization drops to a plan
        // without coding agents; `PlanCleanup` then removes the account.
        if (!(yield* runsAgents(account.organizationId)))
          return yield* new AgentAccountNotFound({
            message:
              "Coding agents aren't on this organization's plan. Move to Pro, or Team for a team, under Settings → Plan and billing.",
          });
        return account;
      });

      /** Each account's key, then its row with its controller's teardown in one transaction. */
      const removeAccounts = (
        heldAccounts: ReadonlyArray<{ id: AgentAccountId; organizationId: OrganizationId }>,
      ) =>
        Effect.forEach(
          heldAccounts,
          Effect.fnUntraced(function* ({ id, organizationId }) {
            yield* secretStore.delete(...keySecretOf(organizationId, id)).pipe(Effect.orDie);
            yield* Effect.gen(function* () {
              yield* database
                .delete(agentAccounts)
                .where(eq(agentAccounts.id, id))
                .pipe(Effect.orDie);
              yield* syncController(id, "removed");
            }).pipe(outbox.withTransaction);
          }),
          { discard: true },
        );

      const reconcileControllers = Effect.fn("AgentAccount.reconcileControllers")(function* () {
        // A member's accounts outlive them however they went (removed under People, through Better
        // Auth): their controllers already stop, and here their rows and keys go too.
        yield* removeAccounts(
          yield* database
            .select({ id: agentAccounts.id, organizationId: agentAccounts.organizationId })
            .from(agentAccounts)
            .leftJoin(members, accountMember)
            .where(and(isNotNull(agentAccounts.userId), isNull(members.userId)))
            .pipe(Effect.orDie),
        );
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

      /** The names its controller takes sessions for: one per repository of the organization. */
      const sessionTypesOf = Effect.fn("AgentAccount.sessionTypesOf")(function* (
        agentAccountId: AgentAccountId,
      ) {
        const account = yield* activeAccount(agentAccountId);
        const organizationRepositories = yield* repository.list(account.organizationId);
        return withVendor(account, organizationRepositories).sessionTypes.map(({ name }) => name);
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
            message: "The agent account's key is gone. Add it again.",
          });
        return {
          key: key.value,
          dispatchKey: dispatchKeyOf(controllersKey, agentAccountId),
        };
      });

      const recordReports = Effect.fn("AgentAccount.recordReports")(function* (
        controllerReports: ReadonlyArray<ControllerReport>,
      ) {
        const reportedAt = DateTime.toDate(yield* DateTime.now);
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

      /**
       * Every account a person holds, in any organization, or every account of an organization
       * being deleted: each key, then its row, and its controller is stopped.
       */
      const removeAccountsOf = Effect.fn("AgentAccount.removeAccountsOf")(function* (
        accountHolder: AccountHolder,
      ) {
        yield* removeAccounts(
          yield* database
            .select({ id: agentAccounts.id, organizationId: agentAccounts.organizationId })
            .from(agentAccounts)
            .where(accountsHeldBy(accountHolder))
            .pipe(Effect.orDie),
        );
      });

      return {
        vendors,
        list,
        add,
        remove,
        removeAccountsOf,
        accountsToRun,
        organizationsWithAccounts,
        activeAccount,
        sessionTypesOf,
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
    Layer.provide(BillingPlan.layer),
    Layer.provide(AgentLink.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(ServerConfig.layer),
  );
}
