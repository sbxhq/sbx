import {
  ConnectionId,
  newId,
  newOperationId,
  OrganizationId,
  SandboxId,
} from "../packages/contract/src/index.ts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "vite-plus/test";

import { Connection } from "../apps/server/src/connection/Connection.ts";
import type {
  ProviderClient,
  StartingDetail,
} from "../apps/server/src/connection/provider/ProviderClient.ts";
import { ProviderError } from "../apps/server/src/connection/provider/ProviderError.ts";
import { DeadLetter } from "../apps/server/src/dead-letter/DeadLetter.ts";
import { GitHub } from "../apps/server/src/github/GitHub.ts";
import { GitHubApp } from "../apps/server/src/github/GitHubApp.ts";
import { RepositoryVariable } from "../apps/server/src/repository/RepositoryVariable.ts";
import { SandboxOperationSteps } from "../apps/server/src/sandbox/operation/SandboxOperationSteps.ts";
import { PullRequestReport } from "../apps/server/src/sandbox/PullRequestReport.ts";
import { SandboxCredential } from "../apps/server/src/sandbox/SandboxCredential.ts";
import { SandboxStore } from "../apps/server/src/sandbox/SandboxStore.ts";
import { ServerConfig } from "../apps/server/src/ServerConfig.ts";
import { ServiceResourceStore } from "../apps/server/src/service/ServiceResourceStore.ts";
import { Tunnel } from "../apps/server/src/tunnel/Tunnel.ts";
import { WorkflowStep } from "../apps/server/src/workflow/steps.ts";

// How long a start waits for its VM, with the real steps on a clock the test moves and a provider
// that says how far it is by that clock.

const sandboxId = Schema.decodeSync(SandboxId)(newId("sandbox"));
const organizationId = Schema.decodeSync(OrganizationId)(newId("organization"));
const connectionId = Schema.decodeSync(ConnectionId)(newId("connection"));

const notCalled = Effect.die("These tests never call this");

/** A VM as its provider tells it, by the seconds since its start began. */
type StartingVm = {
  readonly runsAfter: number;
  readonly startingDetail?: (seconds: number) => StartingDetail | null;
  /** When asking for its state fails, once. */
  readonly failsAt?: number;
};

const clientOf = ({ runsAfter, startingDetail, failsAt }: StartingVm): ProviderClient => {
  const secondsNow = Effect.map(Clock.currentTimeMillis, (now) => now / 1000);
  let failed = false;
  const progress: Pick<ProviderClient, "startingDetail"> = {};
  if (startingDetail !== undefined) {
    Object.assign(progress, {
      startingDetail: () =>
        Effect.map(secondsNow, (seconds) => Option.fromNullOr(startingDetail(seconds))),
    });
  }
  return {
    providerId: "e2b",
    reservedPorts: [],
    webhooks: Option.none(),
    state: Effect.fnUntraced(function* () {
      const seconds = yield* secondsNow;
      if (failsAt !== undefined && seconds >= failsAt && !failed) {
        failed = true;
        return yield* new ProviderError({
          providerId: "e2b",
          operation: "state",
          failure: "unavailable",
          retryable: true,
          message: "Unavailable",
        });
      }
      if (seconds >= runsAfter) return Option.some("running" as const);
      return Option.some("starting" as const);
    }),
    ...progress,
    pause: () => notCalled,
    resume: () => notCalled,
    exec: () => notCalled,
    checkKey: notCalled,
    labelledSandboxes: notCalled,
    create: () => notCalled,
    destroy: () => notCalled,
    destroyLeaks: () => notCalled,
    buildImage: () => notCalled,
    discardBuild: () => notCalled,
    deleteImage: () => notCalled,
    portEndpoint: () => notCalled,
    isPortClosed: () => false,
  };
};

const stepsLayerOf = (startingVm: StartingVm) =>
  SandboxOperationSteps.layerNoDeps.pipe(
    Layer.provide([
      Layer.mock(SandboxStore)({ recordCopiedPercent: () => Effect.void }),
      Layer.mock(Connection)({ clientFor: () => Effect.succeed(clientOf(startingVm)) }),
      Layer.mock(DeadLetter)({}),
      Layer.mock(ServiceResourceStore)({}),
      Layer.mock(RepositoryVariable)({}),
      Layer.mock(GitHubApp)({}),
      Layer.mock(GitHub)({}),
      Layer.mock(SandboxCredential)({}),
      Layer.mock(PullRequestReport)({}),
      Layer.mock(Tunnel)({}),
      Layer.mock(ServerConfig)({ apiUrl: new URL("https://sbx.test") }),
    ]),
  );

/** What a wait for the VM comes to, after how many minutes, and the steps it journaled. */
const waitFor = (startingVm: StartingVm, receivesEvents: boolean) => {
  const stepNames: Array<string> = [];
  const waiting = Effect.gen(function* () {
    const operationId = newOperationId();
    const context = yield* Effect.context();
    const steps = yield* (yield* SandboxOperationSteps).stepsFor(sandboxId, operationId, {
      operation: "creating",
      organizationId,
      connectionId,
      externalId: null,
      receivesEvents,
    });
    const ending = yield* steps.waitForProviderSandboxState("running", "vm").pipe(
      Effect.catchTag("ProviderError", ({ message }) => Effect.succeed(message)),
      Effect.provideService(WorkflowStep, {
        instanceId: operationId,
        run: (name, _config, execute) => {
          stepNames.push(name);
          return execute();
        },
        // The provider's event never comes, so each wait ends by its timeout.
        waitForEvent: (_name, _eventType, timeoutMinutes) =>
          Effect.runPromiseWith(context)(
            Effect.sleep(Duration.minutes(timeoutMinutes)).pipe(Effect.as(null)),
          ),
        dispatchJobs: () => Promise.resolve(),
      }),
    );
    return { ending, minutes: (yield* Clock.currentTimeMillis) / 60_000 };
  });
  return Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(waiting);
      while (fiber.pollUnsafe() === undefined) {
        yield* TestClock.adjust("1 second");
        // Steps are Promises, which only the real event loop runs.
        yield* Effect.callback<void>((resume) => {
          setImmediate(() => resume(Effect.void));
        });
      }
      return { ...(yield* Fiber.join(fiber)), stepNames };
    }).pipe(Effect.provide([stepsLayerOf(startingVm), TestClock.layer()])),
  );
};

const copying = (copiedPercent: number | null, copiedFiles = 0): StartingDetail => ({
  phase: "hydrating",
  copiedPercent,
  copiedFiles,
  totalFiles: 397_000,
});

describe.each([
  { how: "polling", receivesEvents: false },
  { how: "waiting for events", receivesEvents: true },
])("a start whose VM takes its time, $how", ({ receivesEvents }) => {
  it("waits for a copy that keeps moving past five minutes", async () => {
    const { ending, minutes } = await waitFor(
      {
        runsAfter: 390,
        startingDetail: (seconds) => {
          if (seconds < 44) return null;
          return copying(Math.min(99, Math.floor((seconds - 44) * 0.28)));
        },
      },
      receivesEvents,
    );
    expect(ending).toBe("running");
    expect(minutes).toBeGreaterThanOrEqual(6.5);
    expect(minutes).toBeLessThan(7.1);
  });

  it("gives up five minutes after a copy stops, and says where", async () => {
    const { ending, minutes } = await waitFor(
      {
        runsAfter: Infinity,
        startingDetail: (seconds) => copying(Math.min(62, Math.floor(seconds / 4))),
      },
      receivesEvents,
    );
    expect(ending).toBe(
      "The provider sandbox didn't become running and made no progress for 5 minutes; it is still starting, with 62% of its files copied (hydrating).",
    );
    // It stopped after 4 minutes and 8 seconds; an event wait sees that at its next read.
    expect(minutes).toBeGreaterThan(9.1);
    expect(minutes).toBeLessThan(10.1);
  });

  it("waits while a provider finishes a copy without saying anything new", async () => {
    const { ending } = await waitFor(
      {
        runsAfter: 420,
        startingDetail: (seconds) => copying(Math.min(94, Math.floor(seconds / 2))),
      },
      receivesEvents,
    );
    expect(ending).toBe("running");
  });

  it("gives up after twenty minutes, however steadily it moves", async () => {
    const { ending, minutes } = await waitFor(
      { runsAfter: Infinity, startingDetail: (seconds) => copying(Math.floor(seconds / 30)) },
      receivesEvents,
    );
    expect(ending).toContain("within 20 minutes");
    expect(minutes).toBeGreaterThanOrEqual(20);
    expect(minutes).toBeLessThan(20.1);
  });

  it("gives a provider that says nothing of its start five minutes too", async () => {
    const { ending, minutes } = await waitFor({ runsAfter: Infinity }, receivesEvents);
    expect(ending).toContain("no progress for 5 minutes; it is still starting.");
    expect(minutes).toBeGreaterThanOrEqual(5);
    expect(minutes).toBeLessThan(5.1);
  });

  it("counts files copied before the provider knows the percentage", async () => {
    const { ending } = await waitFor(
      { runsAfter: 400, startingDetail: (seconds) => copying(null, Math.floor(seconds)) },
      receivesEvents,
    );
    expect(ending).toBe("running");
  });

  it("counts a new phase, and not going back and forth between two", async () => {
    const { ending, minutes } = await waitFor(
      {
        runsAfter: Infinity,
        startingDetail: (seconds) => {
          if (seconds < 150) return { phase: "dvol", copiedPercent: 40 };
          if (Math.floor(seconds / 60) % 2 === 0) return { phase: "stuck", copiedPercent: 40 };
          return { phase: "hydrating", copiedPercent: 40 };
        },
      },
      receivesEvents,
    );
    expect(ending).toContain("no progress for 5 minutes");
    expect(minutes).toBeGreaterThan(7);
    expect(minutes).toBeLessThan(9.1);
  });
});

it("keeps one limit of twenty minutes when the provider couldn't be asked meanwhile", async () => {
  const { ending, minutes } = await waitFor(
    {
      runsAfter: Infinity,
      startingDetail: (seconds) => copying(Math.floor(seconds / 30)),
      failsAt: 900,
    },
    false,
  );
  expect(ending).toContain("within 20 minutes");
  expect(minutes).toBeLessThan(20.1);
});

it("keeps the names of the first three event waits, which a deploy may find journaled", async () => {
  const { stepNames } = await waitFor({ runsAfter: 170 }, true);
  expect(stepNames).toEqual([
    "ReadBeforeAwaitingRunning",
    "FollowStart",
    "ReadAfterAwaitingRunning",
    "FollowStart2",
    "ReadAfterAwaitingRunning2",
    "FollowStart3",
    "ReadAfterAwaitingRunning3",
  ]);
});
