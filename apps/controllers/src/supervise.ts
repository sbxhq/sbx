import {
  AgentAccountId,
  type AgentAccountToRun,
  AgentVendorId,
  type ControllerReport,
  ControllerStates,
} from "@sbx/contract";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { ChildProcessSpawner } from "effect/process";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { controllerOf } from "./controller/controllerOf.ts";
import { ControllerSignal } from "./controller/VendorController.ts";
import { SbxClient } from "./SbxClient.ts";

const SYNC_INTERVAL = Duration.minutes(1);
/** A controller that ran this long before it exited counts as having worked. */
const STEADY_RUN = Duration.minutes(2);
const FIRST_RESTART_DELAY = Duration.seconds(5);
const LONGEST_RESTART_DELAY = Duration.minutes(5);
const STOP_GRACE = Duration.seconds(10);
/** A job's sbx-dispatch gives up within 270 seconds; this covers its last request too. */
const JOBS_GRACE = Duration.seconds(285);
const JOBS_CHECK_INTERVAL = Duration.seconds(1);
const REASON_LINES = 3;
const REASON_CHARACTERS = 500;

type ControllerExit = Data.TaggedEnum<{
  Exited: {};
  /** The vendor refused the key: tried again only after the longest delay, in case it erred. */
  Refused: {};
  StartFailed: { readonly reason: string };
}>;
const ControllerExit = Data.taggedEnum<ControllerExit>();

const restartDelayAfter = (controllerExit: ControllerExit, quickExits: number) => {
  if (ControllerExit.$is("Refused")(controllerExit)) return LONGEST_RESTART_DELAY;
  return Duration.min(Duration.times(FIRST_RESTART_DELAY, 2 ** quickExits), LONGEST_RESTART_DELAY);
};

const reportOf = (agentAccountId: AgentAccountId, controllerSignal: ControllerSignal) =>
  ControllerSignal.$match(controllerSignal, {
    Connected: (): ControllerReport => ({ agentAccountId, state: ControllerStates.Connected }),
    Refused: ({ reason }): ControllerReport => ({
      agentAccountId,
      state: ControllerStates.Refused,
      reason,
    }),
  });

const exitReasonOf = (exitCode: number, recentLines: ReadonlyArray<string>) => {
  const stopped = `Its runner stopped (exit code ${exitCode})`;
  if (recentLines.length === 0) return `${stopped}.`;
  return `${stopped}: ${recentLines.join(" · ")}`.slice(0, REASON_CHARACTERS);
};

/** Set in a container that runs one account (Cloudflare); under Compose the supervisor asks sbx. */
const OneAccount = Config.all({
  agentAccountId: Config.schema(AgentAccountId, "SBX_AGENT_ACCOUNT_ID"),
  vendorId: Config.schema(AgentVendorId, "SBX_AGENT_VENDOR_ID"),
}).pipe(Config.option);

/** The controllers keep running while sbx can't be asked. */
export const supervise = Effect.gen(function* () {
  const sbx = yield* SbxClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;
  const dispatchProgram = yield* Config.String("SBX_DISPATCH_PROGRAM").pipe(
    Config.withDefault("/usr/local/bin/sbx-dispatch"),
  );
  const scope = yield* Effect.scope;
  const launchLimit = yield* Config.schema(
    Schema.Int.check(Schema.isGreaterThan(0)),
    "SBX_CONTROLLER_LAUNCH_LIMIT",
  ).pipe(Config.withDefault(5));
  const launches = yield* Semaphore.make(launchLimit);
  const url = yield* Config.URL("SBX_URL");
  const path = yield* Config.NonEmptyString("PATH");
  const oneAccount = yield* OneAccount;
  const running = new Map<AgentAccountId, Fiber.Fiber<void>>();
  const lastReports = new Map<AgentAccountId, ControllerReport>();

  /** The account's jobs whose sbx-dispatch still runs, read from /proc, since the vendor's CLI starts them. */
  const runningJobsOf = Effect.fnUntraced(function* (agentAccountId: AgentAccountId) {
    const processIds = yield* fileSystem
      .readDirectory("/proc")
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    let runningJobs = 0;
    for (const processId of processIds) {
      if (!/^\d+$/u.test(processId)) continue;
      const isAccountJob = yield* Effect.gen(function* () {
        const executable = yield* fileSystem
          .readLink(`/proc/${processId}/exe`)
          .pipe(Effect.orElseSucceed(() => ""));
        const [program] = (yield* fileSystem.readFileString(`/proc/${processId}/cmdline`)).split(
          "\0",
        );
        // Not any argument: the vendor's CLI is started with the dispatch program as one.
        if (executable !== dispatchProgram && program !== dispatchProgram) return false;
        const environment = yield* fileSystem.readFileString(`/proc/${processId}/environ`);
        return environment.split("\0").includes(`SBX_AGENT_ACCOUNT_ID=${agentAccountId}`);
      }).pipe(Effect.orElseSucceed(() => false));
      if (isAccountJob) runningJobs += 1;
    }
    return runningJobs;
  });

  /** A stopped controller would end the jobs it runs, which its vendor retries only minutes later. */
  const finishRunningJobs = Effect.fnUntraced(function* (agentAccountId: AgentAccountId) {
    const runningJobs = yield* runningJobsOf(agentAccountId);
    if (runningJobs === 0) return;
    yield* Effect.logInfo(`Letting ${runningJobs} running job(s) finish before stopping`);
    const finished = yield* runningJobsOf(agentAccountId).pipe(
      Effect.repeat({
        until: (jobsLeft) => jobsLeft === 0,
        schedule: Schedule.spaced(JOBS_CHECK_INTERVAL),
      }),
      Effect.timeoutOption(JOBS_GRACE),
    );
    if (Option.isNone(finished)) {
      yield* Effect.logWarning(
        `Stopping with jobs still running after ${Duration.format(JOBS_GRACE)}`,
      );
    }
  });

  const reportToSbx = (controllerReports: ReadonlyArray<ControllerReport>) => {
    const payload = { reports: controllerReports };
    if (Option.isNone(oneAccount)) return sbx.agentRunner.reportControllers({ payload });
    const { agentAccountId } = oneAccount.value;
    return sbx.agentRunner.reportAccountControllers({ params: { agentAccountId }, payload });
  };

  const sendReports = (controllerReports: ReadonlyArray<ControllerReport>) =>
    reportToSbx(controllerReports).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Reporting controllers to sbx failed", cause)),
    );

  const reportChange = Effect.fnUntraced(function* (controllerReport: ControllerReport) {
    const lastReport = lastReports.get(controllerReport.agentAccountId);
    if (Equal.equals(lastReport, controllerReport)) return;
    lastReports.set(controllerReport.agentAccountId, controllerReport);
    yield* sendReports([controllerReport]);
  });

  const runOnce = Effect.fnUntraced(
    function* (agentAccountToRun: AgentAccountToRun, home: string) {
      const { agentAccountId, vendorId } = agentAccountToRun;
      const vendorController = controllerOf(vendorId);
      const recentLines: Array<string> = [];
      let refused = false;
      const { handle, key, dispatchKey } = yield* launches.withPermit(
        Effect.gen(function* () {
          const credentials = yield* sbx.agentRunner
            .controllerCredentials({ params: { agentAccountId } })
            .pipe(Effect.timeout("30 seconds"));
          const child = yield* spawner.spawn(
            vendorController.command({
              key: credentials.key,
              home,
              dispatchProgram,
              env: {
                PATH: path,
                SBX_URL: url.href,
                SBX_DISPATCH_KEY: Redacted.value(credentials.dispatchKey),
                SBX_AGENT_ACCOUNT_ID: agentAccountId,
                SBX_AGENT_VENDOR_ID: vendorId,
              },
            }),
          );
          return { handle: child, ...credentials };
        }),
      );
      // Runs before the spawner's own finalizer, so a controller that ignores SIGTERM still stops.
      // Stopping the controller signals its process group, the jobs it started included, except a
      // vendor's detached ones (Cursor's), which finishRunningJobs waits for.
      yield* Effect.addFinalizer(
        Effect.fnUntraced(function* (exit) {
          if (Exit.hasInterrupts(exit)) yield* finishRunningJobs(agentAccountId);
          yield* handle.kill({ forceKillAfter: STOP_GRACE }).pipe(Effect.ignore);
        }),
      );
      yield* handle.all.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach(
          Effect.fnUntraced(function* (line: string) {
            // A vendor's message could quote the key it was given.
            const shownLine = line
              .replaceAll(Redacted.value(key), "[key]")
              .replaceAll(Redacted.value(dispatchKey), "[key]")
              .trim();
            if (shownLine === "") return;
            yield* Effect.logInfo(shownLine);
            recentLines.push(shownLine);
            if (recentLines.length > REASON_LINES) recentLines.shift();
            const controllerSignal = vendorController.signalOf(shownLine);
            if (controllerSignal === undefined) return;
            refused = ControllerSignal.$is("Refused")(controllerSignal);
            yield* reportChange(reportOf(agentAccountId, controllerSignal));
          }),
        ),
      );
      const exitCode = yield* handle.exitCode;
      if (refused) return ControllerExit.Refused();
      yield* reportChange({
        agentAccountId,
        state: ControllerStates.Failing,
        reason: exitReasonOf(exitCode, recentLines),
      });
      return ControllerExit.Exited();
    },
    Effect.scoped,
    Effect.catchTag(
      "AgentAccountNotFound",
      (error) => Effect.succeed(ControllerExit.StartFailed({ reason: error.message })),
      (error) => Effect.succeed(ControllerExit.StartFailed({ reason: error._tag })),
    ),
  );

  const runController = Effect.fnUntraced(
    function* (agentAccountToRun: AgentAccountToRun) {
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "controller-" });
      let quickExits = 0;
      for (;;) {
        const startedAt = yield* Clock.currentTimeMillis;
        const controllerExit = yield* runOnce(agentAccountToRun, home);
        if (ControllerExit.$is("StartFailed")(controllerExit)) {
          yield* reportChange({
            agentAccountId: agentAccountToRun.agentAccountId,
            state: ControllerStates.Failing,
            reason: `sbx couldn't start its runner: ${controllerExit.reason}`,
          });
        }
        const ranFor = Duration.millis((yield* Clock.currentTimeMillis) - startedAt);
        if (Duration.isGreaterThanOrEqualTo(ranFor, STEADY_RUN)) quickExits = 0;
        const restartDelay = Duration.times(
          restartDelayAfter(controllerExit, quickExits),
          yield* Random.nextBetween(0.8, 1),
        );
        quickExits += 1;
        yield* Effect.logInfo(`Starting the controller again in ${Duration.format(restartDelay)}`);
        yield* Effect.sleep(restartDelay);
      }
    },
    Effect.scoped,
    Effect.orDie,
  );

  const sync = Effect.gen(function* () {
    const accountsToRun = yield* sbx.agentRunner.agentAccountsToRun();
    // Replacing a key means removing and re-adding the account, which gives it a new id.
    const active = new Set(accountsToRun.map(({ agentAccountId }) => agentAccountId));
    for (const [agentAccountId, fiber] of running) {
      if (active.has(agentAccountId) && fiber.pollUnsafe() === undefined) continue;
      yield* Fiber.interrupt(fiber);
      running.delete(agentAccountId);
      lastReports.delete(agentAccountId);
      yield* Effect.logInfo("Stopped the controller of an account that went", { agentAccountId });
    }
    for (const accountToRun of accountsToRun) {
      const { agentAccountId, vendorId } = accountToRun;
      if (running.has(agentAccountId)) continue;
      const fiber = yield* runController(accountToRun).pipe(
        Effect.annotateLogs({ agentAccountId, vendorId }),
        Effect.forkIn(scope),
      );
      running.set(agentAccountId, fiber);
      yield* Effect.logInfo("Supervising a controller", { agentAccountId, vendorId });
    }
    if (lastReports.size > 0) yield* sendReports([...lastReports.values()]);
  });

  if (Option.isSome(oneAccount)) {
    const { agentAccountId, vendorId } = oneAccount.value;
    yield* runController(oneAccount.value).pipe(
      Effect.annotateLogs({ agentAccountId, vendorId }),
      Effect.forkIn(scope),
    );
    yield* Effect.logInfo("Supervising one account's controller", { agentAccountId, vendorId });
    const reportAgain = Effect.gen(function* () {
      if (lastReports.size > 0) yield* sendReports([...lastReports.values()]);
    });
    return yield* reportAgain.pipe(Effect.repeat(Schedule.spaced(SYNC_INTERVAL)));
  }

  yield* Effect.logInfo("Asking sbx for the agent accounts to run, every minute");
  return yield* sync.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Asking sbx for the agent accounts to run failed", cause),
    ),
    Effect.repeat(Schedule.spaced(SYNC_INTERVAL)),
  );
});
