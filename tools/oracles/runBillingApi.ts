import { Billing } from "@sbx/server/billing/api/Billing";
import { Repository } from "@sbx/server/repository/Repository";
import { SandboxStore } from "@sbx/server/sandbox/SandboxStore";
import { ServerConfig } from "@sbx/server/ServerConfig";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  authStoreLayer,
  type BillingWorld,
  billingPlanLayer,
  configLayer,
  ORGANIZATION_ID,
  polarLayer,
  runWith,
} from "./billing-harness.ts";

/**
 * The billing API's service, `Billing`, over the same world as `billing-harness.ts`: the sandbox
 * and repository stores only count, as the overview needs. It registers no tests.
 */

const unused = () => Effect.die("not used by billing");

const sandboxStoreLayer = (billingWorld: BillingWorld) =>
  Layer.succeed(
    SandboxStore,
    SandboxStore.of({
      countRunning: (organizationId) =>
        Effect.sync(() => {
          if (organizationId !== ORGANIZATION_ID) return 0;
          return billingWorld.runningSandboxes;
        }),
      runningSandboxesOf: unused,
      organizationsRunningPast: unused,
      startOperation: unused,
      insertSandbox: unused,
      findOne: unused,
      credentialSandboxId: unused,
      credentialSandbox: unused,
      previewRouteOf: unused,
      findActedOn: unused,
      hasRunner: unused,
      markActive: unused,
      recordStartStep: unused,
      recordCopiedPercent: unused,
      anyUnusedPastTtl: unused,
      unusedPastTtl: unused,
      applyEvent: unused,
      applyAction: unused,
      ensure: unused,
      readOperation: unused,
      record: unused,
      recordWorkspaceReady: unused,
      recordPlainReady: unused,
      readApplication: unused,
      readSetup: unused,
      readRecipeServices: unused,
      readRevision: unused,
      observeApplication: unused,
      connectionHasSandboxes: unused,
      repositoryHasSandboxes: unused,
      pullRequestSandboxes: unused,
      recordPullRequestHead: unused,
      deleteSandboxesOf: unused,
      deleteHistoryOf: unused,
      forgetActor: unused,
    }),
  );

const repositoryLayer = (billingWorld: BillingWorld) =>
  Layer.succeed(
    Repository,
    Repository.of({
      list: unused,
      get: unused,
      listBranches: unused,
      countRepositories: (organizationId) =>
        Effect.sync(() => {
          if (organizationId !== ORGANIZATION_ID) return 0;
          return billingWorld.repositories;
        }),
      add: unused,
      changeConnection: unused,
      changePreviewAccess: unused,
      changePullRequestSandboxes: unused,
      remove: unused,
      recipe: unused,
      saveRecipe: unused,
    }),
  );

const billingLayer = (billingWorld: BillingWorld) =>
  Billing.layerNoDeps.pipe(
    Layer.provide(
      Layer.mergeAll(
        billingPlanLayer(billingWorld),
        polarLayer(billingWorld),
        authStoreLayer(billingWorld),
        sandboxStoreLayer(billingWorld),
        repositoryLayer(billingWorld),
        ServerConfig.layer,
      ),
    ),
    Layer.provide(configLayer(billingWorld)),
  );

/** Runs a program with the real `Billing` over the world; see `runWith`. */
export const runBillingApi = <A>(
  billingWorld: BillingWorld,
  program: Effect.Effect<A, never, Billing>,
) => runWith(program, billingLayer(billingWorld));
