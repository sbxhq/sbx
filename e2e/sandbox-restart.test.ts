import {
  ConnectionId,
  newId,
  OrganizationId,
  type SandboxAction,
  SandboxId,
} from "../packages/contract/src/index.ts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql/SqlClient";
import * as ChildProcess from "node:child_process";
import * as FileSystem from "node:fs";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { AuthStore } from "../apps/server/src/auth/AuthStore.ts";
import { BillingPlan } from "../apps/server/src/billing/BillingPlan.ts";
import { Connection } from "../apps/server/src/connection/Connection.ts";
import type { ProviderClient } from "../apps/server/src/connection/provider/ProviderClient.ts";
import { Database } from "../apps/server/src/database/Database.ts";
import { withInvocationDatabase } from "../apps/server/src/database/InvocationDatabase.ts";
import { DeadLetter } from "../apps/server/src/dead-letter/DeadLetter.ts";
import { GitHub } from "../apps/server/src/github/GitHub.ts";
import { GitHubApp } from "../apps/server/src/github/GitHubApp.ts";
import { Outbox } from "../apps/server/src/outbox/Outbox.ts";
import { RepositoryVariable } from "../apps/server/src/repository/RepositoryVariable.ts";
import { SandboxApplicationJob, SandboxRunJob } from "../apps/server/src/sandbox/messages.ts";
import { runSandboxApplication } from "../apps/server/src/sandbox/operation/runSandboxApplication.ts";
import { runSandboxOperation } from "../apps/server/src/sandbox/operation/runSandboxOperation.ts";
import { SandboxOperationSteps } from "../apps/server/src/sandbox/operation/SandboxOperationSteps.ts";
import { PullRequestReport } from "../apps/server/src/sandbox/PullRequestReport.ts";
import { SandboxCredential } from "../apps/server/src/sandbox/SandboxCredential.ts";
import { Actor, SandboxStore } from "../apps/server/src/sandbox/SandboxStore.ts";
import { ServerConfig } from "../apps/server/src/ServerConfig.ts";
import { ServiceResourceStore } from "../apps/server/src/service/ServiceResourceStore.ts";
import { Tunnel } from "../apps/server/src/tunnel/Tunnel.ts";
import { WebhookReceiver } from "../apps/server/src/webhook/WebhookReceiver.ts";
import { WorkflowStep } from "../apps/server/src/workflow/steps.ts";

// Restarting, pausing and resuming a sandbox while its app starts, with the real jobs, outbox,
// scripts and process-compose. This machine is the VM, so run it only in a throwaway container: as
// root, with process-compose on the PATH and a database of its own that is migrated
// (`SBX_DATABASE_URL=… bun apps/server/src/database/initialize.ts`):
// SBX_RESTART_TEST_DATABASE_URL=… bunx vp test run e2e/sandbox-restart.test.ts
const databaseUrl = process.env["SBX_RESTART_TEST_DATABASE_URL"] ?? "";

const HOME = "/home/user";
const CHECKOUT = `${HOME}/restart-test`;
const PORT = 4310;
/** Longer than any test waits, so an app that comes up later than it should fails the test. */
const HEALTH_TIMEOUT_SECONDS = 90;

/** The VM: its commands run here, and a paused one answers none, as a provider's does. */
const vm: { state: "running" | "paused"; readonly commands: Set<ChildProcess.ChildProcess> } = {
  state: "running",
  commands: new Set(),
};

/** What needs more of a VM than this machine is: sshd, and git's access to GitHub. */
const isSkipped = (command: string) =>
  command.includes("SBX_WEBSOCAT_PORT") || command.includes("SBX_GITHUB_HELPER");

const exec: ProviderClient["exec"] = ({ command, cwd = HOME, env = {} }) =>
  Effect.callback((resume) => {
    if (isSkipped(command)) {
      resume(Effect.succeed({ exitCode: 0, outputTail: "" }));
      return;
    }
    const commandEnv = Object.fromEntries(
      Object.entries(env).map(([name, value]) => {
        if (typeof value === "string") return [name, value];
        return [name, Redacted.value(value)];
      }),
    );
    let output = "";
    const running = ChildProcess.spawn("bash", ["-c", command], {
      cwd,
      env: { PATH: process.env["PATH"], HOME, ...commandEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    vm.commands.add(running);
    for (const stream of [running.stdout, running.stderr]) {
      stream.on("data", (outputBuffer: Buffer) => {
        output += outputBuffer.toString("utf8");
      });
    }
    running.on("exit", (exitCode) => {
      // Paused while it ran: the provider's answer is lost, and the caller waits for its deadline.
      if (!vm.commands.delete(running)) return;
      resume(Effect.succeed({ exitCode: exitCode ?? 143, outputTail: output.slice(-4000) }));
    });
  });

const notCalled = Effect.die("These tests never call this");
const vmClient: ProviderClient = {
  providerId: "e2b",
  reservedPorts: [],
  webhooks: Option.none(),
  state: () => Effect.sync(() => Option.some(vm.state)),
  pause: () =>
    Effect.sync(() => {
      vm.state = "paused";
      vm.commands.clear();
    }),
  resume: ({ externalId }) =>
    Effect.sync(() => {
      vm.state = "running";
      return externalId;
    }),
  exec,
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

const storeLayer = SandboxStore.layerNoDeps.pipe(
  Layer.provide(Layer.mock(BillingPlan)({ allowRunningSandbox: () => Effect.void })),
  Layer.provide(Layer.mock(WebhookReceiver)({ receivesEvents: () => Effect.succeed(false) })),
  Layer.provide(AuthStore.layer),
  Layer.provide(Database.layer),
  Layer.provide(Outbox.layer),
  Layer.provide(SandboxCredential.layer),
  Layer.provide(ServerConfig.layer),
);
const stepsLayer = SandboxOperationSteps.layerNoDeps.pipe(
  Layer.provide(storeLayer),
  Layer.provide(Layer.mock(Connection)({ clientFor: () => Effect.succeed(vmClient) })),
  Layer.provide(DeadLetter.layer),
  Layer.provide(
    Layer.mock(ServiceResourceStore)({
      recordPlan: () => Effect.succeed({ await: [], refusals: [] }),
      awaitOperations: () => Effect.succeed([]),
      readOutputs: () => Effect.succeed({ outputs: {}, refusals: [] }),
    }),
  ),
  Layer.provide(
    Layer.mock(RepositoryVariable)({ envOf: () => Effect.succeed({ env: {}, secrets: [] }) }),
  ),
  Layer.provide(Layer.mock(GitHubApp)({})),
  Layer.provide(Layer.mock(GitHub)({ sandboxPerson: () => Effect.succeed(null) })),
  Layer.provide(SandboxCredential.layer),
  Layer.provide(Layer.mock(PullRequestReport)({ reportSandbox: () => Effect.void })),
  Layer.provide(Layer.mock(Tunnel)({ open: () => Effect.succeedNone })),
  Layer.provide(ServerConfig.layer),
);
const runtime = ManagedRuntime.make(
  Layer.mergeAll(storeLayer, stepsLayer, Outbox.layer, Database.layer),
);
type Services = SandboxStore | SandboxOperationSteps | Outbox | Database | SqlClient;

const run = <A, E>(effect: Effect.Effect<A, E, Services>) =>
  runtime.runPromise(effect.pipe(withInvocationDatabase(Redacted.make(databaseUrl))));

const sql = <A extends object>(
  templateStringsArray: TemplateStringsArray,
  ...values: ReadonlyArray<string | number | boolean>
) => run(SqlClient.use((client) => client<A>(templateStringsArray, ...values)).pipe(Effect.orDie));

const organizationId = Schema.decodeSync(OrganizationId)(newId("organization"));
const connectionId = Schema.decodeSync(ConnectionId)(newId("connection"));
const userId = newId("user");
const repositoryId = newId("repository");
let sandboxId = Schema.decodeSync(SandboxId)(newId("sandbox"));

/** Runs jobs as the Workflows do: each on its own, a queue's next one once the last is done. */
const runJobs = Effect.gen(function* () {
  const outbox = yield* Outbox;
  while (true) {
    for (const jobClaim of yield* outbox.claim("restart-test", 10)) {
      const startedJob = Option.getOrThrow(yield* outbox.start(jobClaim));
      const { payload } = startedJob;
      let body: Effect.Effect<unknown, never, SandboxOperationSteps | WorkflowStep> = Effect.void;
      if (startedJob.kind === SandboxRunJob.kind) {
        body = Schema.decodeEffect(Schema.toCodecJson(SandboxRunJob.payload))(payload).pipe(
          Effect.orDie,
          Effect.flatMap(runSandboxOperation),
        );
      }
      if (startedJob.kind === SandboxApplicationJob.kind) {
        body = Schema.decodeEffect(Schema.toCodecJson(SandboxApplicationJob.payload))(payload).pipe(
          Effect.orDie,
          Effect.flatMap(runSandboxApplication),
        );
      }
      yield* body.pipe(
        Effect.provideService(WorkflowStep, {
          instanceId: jobClaim.instanceId,
          run: (_name, _config, execute) => execute(),
          waitForEvent: () => Promise.resolve(null),
          dispatchJobs: () => Promise.resolve(),
        }),
        Effect.andThen(outbox.complete(jobClaim)),
        withInvocationDatabase(Redacted.make(databaseUrl)),
        Effect.forkChild,
      );
    }
    yield* Effect.sleep("200 millis");
  }
});

/** A recipe whose setup and web process each say its version; the app answers only at `/`. */
const saveRecipe = (recipe: {
  readonly setupVersion: string;
  readonly webVersion: string;
  readonly health: string;
}) =>
  sql`update recipes set sbx_yaml = ${[
    `setup: echo ${recipe.setupVersion} >> setup-runs`,
    `health_timeout: ${HEALTH_TIMEOUT_SECONDS}`,
    "processes:",
    "  web:",
    `    run: exec python3 -m http.server ${PORT} --directory ${CHECKOUT}/${recipe.webVersion}`,
    "    ports:",
    `      app: { port: ${PORT}, health: ${recipe.health} }`,
    "",
  ].join("\n")} where repository_id = ${repositoryId}`;

const act = (sandboxAction: SandboxAction) =>
  run(
    SandboxStore.use((sandboxStore) =>
      sandboxStore.applyAction({ sandboxId, action: sandboxAction, actor: Actor.Job() }),
    ),
  );

const readSandbox = async () => {
  const [sandbox] = await sql<{
    state: string;
    application_state: string | null;
  }>`select state, application_state from sandboxes where id = ${sandboxId}`;
  return sandbox;
};

/** The version the web process runs, with its pid; none while it doesn't. */
const webProcesses = () =>
  ChildProcess.spawnSync("pgrep", ["-af", `^python3 -m http.server ${PORT}`], { encoding: "utf8" })
    .stdout.trim()
    .split("\n")
    .filter((line) => line !== "");
const webVersions = () => webProcesses().map((line) => line.split("/").at(-1));

const setupRuns = () => {
  try {
    return FileSystem.readFileSync(`${CHECKOUT}/setup-runs`, "utf8").trim().split("\n");
  } catch {
    return [];
  }
};

const briefing = () => FileSystem.readFileSync("/var/lib/sbx/application/status", "utf8");

const eventually = (assertion: () => void | Promise<void>, seconds = 25) =>
  expect
    .poll(
      async () => {
        try {
          await assertion();
          return "ok";
        } catch (error) {
          return String(error);
        }
      },
      { timeout: seconds * 1000, interval: 200 },
    )
    .toBe("ok");

const reaches = (state: string, applicationState: string | null) =>
  eventually(async () => {
    expect(await readSandbox()).toEqual({ state, application_state: applicationState });
  });

const checksHealth = () =>
  eventually(() => {
    const checks = ChildProcess.spawnSync("pgrep", ["-f", "project is-ready"], {
      encoding: "utf8",
    });
    expect(checks.stdout).not.toBe("");
  });

describe.runIf(databaseUrl !== "")("an app that starts while its sandbox moves on", () => {
  let jobs: Fiber.Fiber<unknown, unknown> | null = null;

  beforeEach(async () => {
    ChildProcess.spawnSync("pkill", ["-TERM", "-f", "^process-compose .*(up|is-ready)"]);
    await eventually(() => expect(webProcesses()).toEqual([]));
    FileSystem.rmSync(CHECKOUT, { recursive: true, force: true });
    FileSystem.rmSync(`${HOME}/.sbx`, { recursive: true, force: true });
    for (const version of ["v1", "v2"]) {
      FileSystem.mkdirSync(`${CHECKOUT}/${version}`, { recursive: true });
    }
    FileSystem.mkdirSync(`${HOME}/.sbx`, { recursive: true });
    vm.state = "running";
    sandboxId = Schema.decodeSync(SandboxId)(newId("sandbox"));
    await sql`insert into users (id, name, email, email_verified, created_at, updated_at)
      values (${userId}, 'Ada', ${`${userId}@example.com`}, true, now(), now()) on conflict do nothing`;
    await sql`insert into organizations (id, name, slug, created_at, personal)
      values (${organizationId}, 'Ada', ${organizationId.replace("_", "-")}, now(), true) on conflict do nothing`;
    await sql`insert into connections (id, organization_id, provider_id)
      values (${connectionId}, ${organizationId}, 'e2b') on conflict do nothing`;
    await sql`insert into images (id, organization_id, connection_id, status, started_at, reference)
      values (${newId("image")}, ${organizationId}, ${connectionId}, 'built', now(), 'base') on conflict do nothing`;
    await sql`insert into repositories (id, organization_id, owner, name, default_branch)
      values (${repositoryId}, ${organizationId}, 'acme', 'restart-test', 'main') on conflict do nothing`;
    await sql`insert into recipes (id, organization_id, repository_id, dockerfile, sbx_yaml)
      values (${newId("recipe")}, ${organizationId}, ${repositoryId}, 'FROM sbx/base', '') on conflict do nothing`;
    await sql`insert into sandboxes (id, organization_id, repository_id, branch, connection_id, created_by_user_id,
        name, ssh_host, state, application_state, external_id, revision)
      values (${sandboxId}, ${organizationId}, ${repositoryId}, 'main', ${connectionId}, ${userId},
        'test', ${sandboxId}, 'running', 'stopped', 'vm', 1)`;
    const sandboxSetup = await run(
      SandboxStore.use((sandboxStore) => sandboxStore.readSetup(sandboxId)),
    );
    // Its workspace is there already: these tests are about the app in it.
    FileSystem.writeFileSync(
      `${HOME}/.sbx/prepared`,
      Option.getOrThrow(sandboxSetup).recipeFingerprint,
    );
    jobs = runtime.runFork(runJobs.pipe(withInvocationDatabase(Redacted.make(databaseUrl))));
  });

  afterEach(async () => {
    if (jobs !== null) await Effect.runPromise(Fiber.interrupt(jobs));
    await sql`delete from outbox where organization_id = ${organizationId}`;
    await sql`delete from sandboxes where id = ${sandboxId}`;
  });

  afterAll(async () => {
    ChildProcess.spawnSync("pkill", ["-TERM", "-f", "^process-compose up"]);
    await runtime.dispose();
  });

  it("stops the old app before a restart during its health check is done", async () => {
    await saveRecipe({ setupVersion: "v1", webVersion: "v1", health: "/missing" });
    await act("restart");
    await checksHealth();
    expect(webVersions()).toEqual(["v1"]);

    await saveRecipe({ setupVersion: "v2", webVersion: "v2", health: "/" });
    await act("restart");
    await reaches("running", "starting");
    expect(webVersions()).not.toContain("v1");
    await reaches("running", "healthy");
    expect(webVersions()).toEqual(["v2"]);
    expect(setupRuns()).toEqual(["v1", "v2"]);
  }, 80_000);

  it("starts the app of a resume without waiting for the health check a pause cut off", async () => {
    await saveRecipe({ setupVersion: "v1", webVersion: "v1", health: "/missing" });
    await act("restart");
    await checksHealth();
    await act("pause");
    await reaches("paused", null);

    await saveRecipe({ setupVersion: "v2", webVersion: "v2", health: "/" });
    await act("resume");
    await reaches("running", "healthy");
    expect(webVersions()).toEqual(["v2"]);
    expect(setupRuns()).toEqual(["v1", "v2"]);
  }, 80_000);

  it("runs a setup changed while paused, though the processes kept running", async () => {
    await saveRecipe({ setupVersion: "v1", webVersion: "v1", health: "/" });
    await act("restart");
    await reaches("running", "healthy");
    await act("pause");
    await reaches("paused", null);

    await saveRecipe({ setupVersion: "v2", webVersion: "v1", health: "/" });
    await act("resume");
    await reaches("running", "healthy");
    expect(setupRuns()).toEqual(["v1", "v2"]);
    await eventually(() => expect(briefing()).toContain("setup ran (done by"));
  }, 80_000);

  it("leaves the processes alone when nothing changed while paused", async () => {
    await saveRecipe({ setupVersion: "v1", webVersion: "v1", health: "/" });
    await act("restart");
    await reaches("running", "healthy");
    const processesBefore = webProcesses();
    await act("pause");
    await reaches("paused", null);
    await act("resume");
    await reaches("running", "healthy");
    expect(webProcesses()).toEqual(processesBefore);
    expect(setupRuns()).toEqual(["v1"]);
    await eventually(() => expect(briefing()).toContain("its processes kept running"));
  }, 80_000);
});
