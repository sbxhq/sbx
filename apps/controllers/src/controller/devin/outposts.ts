import { BunRuntime, BunServices } from "@effect/platform-bun";
import { AgentAccountId, AgentJobOperations, type AgentJobOperation } from "@sbx/contract";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { SbxClient } from "../../SbxClient.ts";
import { DEVIN_JOB } from "./DevinController.ts";

/**
 * sbx's controller for one Devin service user's outposts, run by `DevinController`: Devin has no
 * controller to run, only a queue to claim from (its Fleet API). Each pass reads the account's
 * outposts and the queue; it claims a pending session on an outpost named after one of the
 * organization's repositories (another worker's outposts are left alone) and runs `sbx-dispatch` to
 * spawn its sandbox, pauses the sandbox once Devin suspends the session, and deletes it once the
 * session ends, releasing the claim after each. A sandbox's `devin-remote` exits on its own when its
 * session sleeps or ends. One runs per account: a second with the same acceptor id would renew the
 * first one's claims and start their sessions again.
 */

const API_URL = "https://api.devin.ai";
const POLL_EVERY = Duration.seconds(5);
/** Every call to Devin, its body included; a stalled one would stop the whole loop. */
const CALL_TIMEOUT = Duration.seconds(30);
/** An sbx-dispatch run, past its own patience; it is killed after this. */
const DISPATCH_TIMEOUT = Duration.minutes(5);
/**
 * A claim lapses about 5 minutes after it was made or renewed (Devin's operator renews within a
 * minute of its deadline), and the session goes back to the queue while its runner still works.
 */
const RENEW_EVERY = Duration.minutes(1);
/** How long the organization's session types, or sbx's failure to list them, are kept. */
const SESSION_TYPES_FOR = Duration.minutes(1);
/** The queue is read whole each pass, up to this many pages. */
const MAX_QUEUE_PAGES = 20;
/** Sessions whose sandboxes start at once: each holds an sbx-dispatch for up to its patience. */
const SPAWN_LIMIT = 8;
/** A session sbx refused isn't claimed again for this long, so its message stays in Devin's view. */
const REFUSED_FOR = Duration.minutes(10);
/** A session sbx couldn't start yet waits this long before it's claimed again. */
const RETRY_AFTER = Duration.seconds(30);
/** sbx-dispatch exits 2 when sbx refused the session, 1 when it may start later (`DevinController`). */
const REFUSED_EXIT = 2;

/** The phases sbx acts on; any other reads as `other` and is left alone. */
const OutpostPhase = Schema.Literals(["pending", "claimed", "other"]).pipe(
  Schema.catchDecoding(() => Effect.succeedSome<"other">("other")),
);

/** The session statuses sbx acts on; any other (a session starting or running) reads as `other`. */
const SessionStatus = Schema.Literals(["pending", "suspended", "terminated", "other"]).pipe(
  Schema.catchDecoding(() => Effect.succeedSome<"other">("other")),
);

const QueueEntry = Schema.Struct({
  metadata: Schema.Struct({ session_id: Schema.String, outpost_id: Schema.String }),
  spec: Schema.Struct({
    kind: Schema.optionalKey(Schema.NullOr(Schema.String)),
    platform: Schema.optionalKey(Schema.NullOr(Schema.String)),
    remote_binary_sha: Schema.optionalKey(Schema.NullOr(Schema.String)),
    image: Schema.optionalKey(Schema.NullOr(Schema.String)),
    image_build: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    network_policy: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ enabled: Schema.optionalKey(Schema.NullOr(Schema.Boolean)) })),
    ),
  }),
  status: Schema.Struct({
    phase: OutpostPhase,
    acceptor_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    session_status: Schema.optionalKey(Schema.NullOr(SessionStatus)),
    connect_token: Schema.optionalKey(Schema.NullOr(Schema.RedactedFromValue(Schema.String))),
    gateway_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
});
type QueueEntry = typeof QueueEntry.Type;

/** What Devin says of a session that left the queue. */
type SessionFate = "terminated" | "gone" | "unknown";

const QueuePage = Schema.Struct({
  items: Schema.Array(QueueEntry),
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  has_next_page: Schema.optionalKey(Schema.Boolean),
});

const OutpostList = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      metadata: Schema.Struct({ outpost_id: Schema.String }),
      spec: Schema.Struct({ name: Schema.String }),
    }),
  ),
});

class DevinRefusedToken extends Schema.TaggedError<DevinRefusedToken>()("DevinRefusedToken", {
  status: Schema.Finite,
}) {}

const outposts = Effect.gen(function* () {
  const token = yield* Config.Redacted("DEVIN_OUTPOSTS_TOKEN");
  const agentAccountId = yield* Config.schema(AgentAccountId, "SBX_AGENT_ACCOUNT_ID");
  const dispatchProgram = yield* Config.NonEmptyString("SBX_DISPATCH_PROGRAM");
  // What sbx-dispatch needs to reach sbx, from the supervisor; never the Devin token.
  const dispatchEnv = yield* Config.all({
    PATH: Config.String("PATH").pipe(Config.withDefault("/usr/bin:/bin")),
    HOME: Config.NonEmptyString("HOME"),
    SBX_URL: Config.NonEmptyString("SBX_URL"),
    SBX_DISPATCH_KEY: Config.NonEmptyString("SBX_DISPATCH_KEY"),
    SBX_AGENT_ACCOUNT_ID: Config.NonEmptyString("SBX_AGENT_ACCOUNT_ID"),
    SBX_AGENT_VENDOR_ID: Config.NonEmptyString("SBX_AGENT_VENDOR_ID"),
  });
  const acceptorId = `sbx-${agentAccountId}`;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const sbx = yield* SbxClient;
  const spawns = yield* Semaphore.make(SPAWN_LIMIT);
  const httpClient = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest((request) =>
      request.pipe(
        HttpClientRequest.prependUrl(`${API_URL}/opbeta`),
        HttpClientRequest.bearerToken(Redacted.value(token)),
      ),
    ),
  );

  /** Sessions with a dispatch running, ours with a sandbox, and the ones to leave alone a while. */
  const dispatching = new Set<string>();
  const claimedByUs = new Set<string>();
  const notBefore = new Map<string, number>();
  /** Sessions sbx won't run and has told so, once each. */
  const toldWhyNot = new Set<string>();
  let cachedSessionTypes: {
    readonly names: ReadonlySet<string> | null;
    readonly at: number;
  } | null = null;
  /** When sbx last renewed the claim of each session it holds. */
  const renewedAt = new Map<string, number>();
  /** Whether Devin refused a claim since the last one it took, which reported the token refused. */
  let claimRefused = false;

  /** A read of the Fleet API; a refused token ends the program, since nothing works without it. */
  const read = (path: string) =>
    httpClient.get(path).pipe(
      Effect.filterOrFail(
        (response) => response.status !== 401 && response.status !== 403,
        (response) => new DevinRefusedToken({ status: response.status }),
      ),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
    );

  const outpostNames = read("/outposts").pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(OutpostList)),
    Effect.timeout(CALL_TIMEOUT),
    Effect.map(
      ({ items: listedOutposts }) =>
        new Map(listedOutposts.map((outpost) => [outpost.metadata.outpost_id, outpost.spec.name])),
    ),
  );

  /** The queue, and whether it was read to its end: only a whole list says a session left it. */
  const queue = Effect.fnUntraced(function* () {
    const entries: Array<QueueEntry> = [];
    let cursor: string | null = null;
    for (let pages = 1; ; pages += 1) {
      let path = "/outposts/devins?first=200";
      if (cursor !== null) path = `${path}&cursor=${encodeURIComponent(cursor)}`;
      const page = yield* read(path).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(QueuePage)),
        Effect.timeout(CALL_TIMEOUT),
      );
      entries.push(...page.items);
      cursor = page.cursor ?? null;
      if (page.has_next_page !== true) return { entries, complete: true };
      if (cursor === null || pages >= MAX_QUEUE_PAGES) return { entries, complete: false };
    }
  });

  /**
   * What Devin says of a session that left the queue: ended, its row gone (Devin also sweeps the
   * rows of sessions that only sleep), or nothing sbx can act on.
   */
  const sessionFate = (sessionId: string) =>
    httpClient.get(`/outposts/devins/${encodeURIComponent(sessionId)}`).pipe(
      Effect.flatMap((response) => {
        if (response.status === 404) return Effect.succeed<SessionFate>("gone");
        return HttpClientResponse.filterStatusOk(response).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(QueueEntry)),
          Effect.map((queueEntry): SessionFate => {
            if (queueEntry.status.session_status === "terminated") return "terminated";
            return "unknown";
          }),
        );
      }),
      Effect.timeout(CALL_TIMEOUT),
      Effect.orElseSucceed((): SessionFate => "unknown"),
    );

  /** Claims again with the same acceptor id, which renews the claim; the answer isn't needed. */
  const renew = (sessionId: string) =>
    HttpClientRequest.post(`/outposts/devins/${encodeURIComponent(sessionId)}/claim`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ acceptor_id: acceptorId }),
      httpClient.execute,
      Effect.timeout(CALL_TIMEOUT),
      Effect.ignore,
    );

  /** The organization's session types, which name the outposts sbx claims on; none if sbx can't say. */
  const sessionTypes = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (
      cachedSessionTypes !== null &&
      now - cachedSessionTypes.at < Duration.toMillis(SESSION_TYPES_FOR)
    ) {
      return cachedSessionTypes.names;
    }
    const names = yield* sbx.agentRunner.accountSessionTypes({ params: { agentAccountId } }).pipe(
      Effect.timeout(CALL_TIMEOUT),
      Effect.map(
        (sessionTypeNames): ReadonlySet<string> | null =>
          new Set(sessionTypeNames.map((name) => name.toLowerCase())),
      ),
      Effect.catch((error) =>
        Effect.as(Console.error(`outposts: sbx didn't list the outposts: ${error.message}`), null),
      ),
    );
    cachedSessionTypes = { names, at: now };
    return names;
  });

  /**
   * Devin shows the session's person this banner: how sbx tells them why it didn't start. Whether
   * Devin took it.
   */
  const tellSession = (sessionId: string, message: string) =>
    HttpClientRequest.post(
      `/outposts/devins/${encodeURIComponent(sessionId)}/operator-message`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({ message: message.slice(0, 2000) }),
      httpClient.execute,
      Effect.timeout(CALL_TIMEOUT),
      Effect.map((response) => response.status < 300),
      Effect.orElseSucceed(() => false),
    );

  const release = (sessionId: string) =>
    HttpClientRequest.post(`/outposts/devins/${encodeURIComponent(sessionId)}/release`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ acceptor_id: acceptorId }),
      httpClient.execute,
      Effect.timeout(CALL_TIMEOUT),
      Effect.ignore,
    );

  /** Runs one job through sbx-dispatch; its output joins this program's, which the supervisor logs. */
  const dispatch = Effect.fnUntraced(
    function* (
      agentJobOperation: AgentJobOperation,
      sessionId: string,
      job: { readonly outpostName: string | null; readonly entry: QueueEntry | null },
    ) {
      const env: Record<string, string> = {
        ...dispatchEnv,
        [DEVIN_JOB.operation]: agentJobOperation,
        [DEVIN_JOB.sessionId]: sessionId,
      };
      if (job.outpostName !== null) env[DEVIN_JOB.outpostName] = job.outpostName;
      const status = job.entry?.status;
      if (status?.connect_token) env[DEVIN_JOB.connectToken] = Redacted.value(status.connect_token);
      if (status?.gateway_url) env[DEVIN_JOB.gatewayUrl] = status.gateway_url;
      const remoteBinarySha = job.entry?.spec.remote_binary_sha;
      if (remoteBinarySha) env[DEVIN_JOB.remoteBinarySha] = remoteBinarySha;
      // sbx-dispatch prints sbx's refusal last, as `sbx: ` and the lines after it.
      let refusal: Array<string> = [];
      const handle = yield* spawner.spawn(
        ChildProcess.make(dispatchProgram, [], {
          env,
          extendEnv: false,
          stdin: "ignore",
          // In this program's process group, so stopping it stops its runs too.
          detached: false,
          forceKillAfter: Duration.seconds(10),
        }),
      );
      yield* handle.all.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) => {
          if (line.startsWith("sbx: ")) refusal = [line.slice("sbx: ".length)];
          else if (refusal.length > 0) refusal.push(line);
          return Console.log(`${sessionId}: ${line}`);
        }),
      );
      return { exitCode: yield* handle.exitCode, refusal: refusal.join("\n") };
      // Closing the scope kills a run that outlives its deadline.
    },
    Effect.timeout(DISPATCH_TIMEOUT),
    Effect.scoped,
  );

  const waitBefore = Effect.fnUntraced(function* (sessionId: string, wait: Duration.Duration) {
    notBefore.set(sessionId, (yield* Clock.currentTimeMillis) + Duration.toMillis(wait));
  });

  /** After a claim: the sandbox through sbx-dispatch, or the claim back in Devin's queue. */
  const startClaimed = Effect.fnUntraced(function* (
    claimedQueueEntry: QueueEntry,
    outpostName: string | null,
  ) {
    const sessionId = claimedQueueEntry.metadata.session_id;
    const { exitCode, refusal } = yield* dispatch(AgentJobOperations.Spawn, sessionId, {
      outpostName,
      entry: claimedQueueEntry,
    });
    if (exitCode === 0) return;
    // Back in the queue for Devin, and left alone for a while so the claim doesn't bounce.
    yield* release(sessionId);
    claimedByUs.delete(sessionId);
    if (exitCode === REFUSED_EXIT) {
      yield* waitBefore(sessionId, REFUSED_FOR);
      if (refusal !== "") yield* tellSession(sessionId, refusal);
      return;
    }
    yield* waitBefore(sessionId, RETRY_AFTER);
  });

  const claimAndStart = Effect.fnUntraced(function* (
    sessionId: string,
    outpostName: string | null,
  ) {
    const claim = yield* HttpClientRequest.post(
      `/outposts/devins/${encodeURIComponent(sessionId)}/claim`,
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({ acceptor_id: acceptorId }),
      httpClient.execute,
      Effect.timeout(CALL_TIMEOUT),
    );
    // Another worker has it.
    if (claim.status === 409) return;
    if (claim.status === 401 || claim.status === 403) {
      // The supervisor reports this line as the token refused (`DevinController`).
      claimRefused = true;
      yield* Console.error(
        `outposts: Devin refused the token's claim (HTTP ${claim.status}); it needs Outposts write.`,
      );
      return yield* waitBefore(sessionId, REFUSED_FOR);
    }
    claimedByUs.add(sessionId);
    if (claim.status < 300 && claimRefused) {
      // The supervisor reports the token accepted again.
      claimRefused = false;
      yield* Console.log(`outposts: watching Devin's queue as ${acceptorId}`);
    }
    yield* HttpClientResponse.filterStatusOk(claim).pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(QueueEntry)),
      Effect.timeout(CALL_TIMEOUT),
      Effect.flatMap((claimedQueueEntry) => startClaimed(claimedQueueEntry, outpostName)),
      Effect.onError(() =>
        Effect.andThen(
          release(sessionId),
          Effect.sync(() => claimedByUs.delete(sessionId)),
        ),
      ),
    );
  });

  /** Claims the session, which renews a claim it already has, and starts its sandbox. */
  const spawnSession = Effect.fnUntraced(function* (sessionId: string, outpostName: string | null) {
    yield* spawns
      .withPermit(claimAndStart(sessionId, outpostName))
      .pipe(
        Effect.catch((error) =>
          Effect.andThen(
            Console.error(`Couldn't claim a session: ${error.message}`),
            waitBefore(sessionId, RETRY_AFTER),
          ),
        ),
      );
  });

  const runSettle = Effect.fnUntraced(function* (
    sessionId: string,
    agentJobOperation: AgentJobOperation,
  ) {
    const { exitCode } = yield* dispatch(agentJobOperation, sessionId, {
      outpostName: null,
      entry: null,
    });
    if (exitCode !== 0) return yield* waitBefore(sessionId, RETRY_AFTER);
    yield* release(sessionId);
    claimedByUs.delete(sessionId);
  });

  /** A suspended session's sandbox pauses and an ended one's goes; the claim is released after. */
  const settleSession = Effect.fnUntraced(function* (
    sessionId: string,
    agentJobOperation: AgentJobOperation,
  ) {
    yield* spawns
      .withPermit(runSettle(sessionId, agentJobOperation))
      .pipe(
        Effect.catch((error) =>
          Effect.andThen(
            Console.error(`Couldn't settle a session: ${error.message}`),
            waitBefore(sessionId, RETRY_AFTER),
          ),
        ),
      );
  });

  /**
   * A session sbx held that left the queue: its sandbox goes once Devin says the session ended, and
   * pauses when its row is gone, since Devin also sweeps the rows of sessions that only sleep; sbx's
   * own timer deletes a paused session's sandbox later.
   */
  const settleVanished = Effect.fnUntraced(function* (sessionId: string) {
    const fate = yield* sessionFate(sessionId);
    if (fate === "terminated") return yield* settleSession(sessionId, AgentJobOperations.Delete);
    if (fate === "gone") return yield* settleSession(sessionId, AgentJobOperations.Pause);
    yield* waitBefore(sessionId, RETRY_AFTER);
  });

  /** Tells the session's person once why sbx won't run it; it stays in Devin's queue. */
  const tellWhyNot = Effect.fnUntraced(function* (sessionId: string, message: string) {
    if (toldWhyNot.has(sessionId)) return;
    if (yield* tellSession(sessionId, message)) return toldWhyNot.add(sessionId);
    // Devin takes one message a session every 30 seconds.
    yield* waitBefore(sessionId, RETRY_AFTER);
  });

  const inBackground = Effect.fnUntraced(function* (sessionId: string, work: Effect.Effect<void>) {
    dispatching.add(sessionId);
    yield* Effect.forkDetach(
      work.pipe(Effect.ensuring(Effect.sync(() => dispatching.delete(sessionId)))),
    );
  });

  const pass = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const namesOfOutposts = yield* outpostNames;
    const { entries, complete } = yield* queue();
    const listed = new Set(entries.map((queueEntry) => queueEntry.metadata.session_id));
    // Only a whole list says a session left; held sessions keep their wait.
    if (complete) {
      for (const sessionId of notBefore.keys()) {
        if (!listed.has(sessionId) && !claimedByUs.has(sessionId)) notBefore.delete(sessionId);
      }
      for (const sessionId of toldWhyNot) {
        if (!listed.has(sessionId)) toldWhyNot.delete(sessionId);
      }
    }
    for (const sessionId of renewedAt.keys()) {
      if (!claimedByUs.has(sessionId)) renewedAt.delete(sessionId);
    }
    for (const queueEntry of entries) {
      const sessionId = queueEntry.metadata.session_id;
      const { status, spec } = queueEntry;
      const held = claimedByUs.has(sessionId);
      const asleep =
        status.session_status === "suspended" || status.session_status === "terminated";
      // Before anything else, a starting or running session sbx holds keeps its claim, its spawn in
      // flight included; a lapsed one is claimed back.
      if (
        held &&
        !asleep &&
        now - (renewedAt.get(sessionId) ?? 0) >= Duration.toMillis(RENEW_EVERY)
      ) {
        renewedAt.set(sessionId, now);
        yield* Effect.forkDetach(renew(sessionId));
      }
      if (dispatching.has(sessionId) || (notBefore.get(sessionId) ?? 0) > now) continue;
      const outpostName = namesOfOutposts.get(queueEntry.metadata.outpost_id) ?? null;
      const ours = status.phase === "claimed" && status.acceptor_id === acceptorId;
      if (ours || held) {
        claimedByUs.add(sessionId);
        if (status.session_status === "suspended") {
          yield* inBackground(sessionId, settleSession(sessionId, AgentJobOperations.Pause));
        }
        if (status.session_status === "terminated") {
          yield* inBackground(sessionId, settleSession(sessionId, AgentJobOperations.Delete));
        }
        // Devin holds the claim for sbx, but sbx doesn't: a run of this program stopped, or a claim's
        // answer or release was lost, before the runner connected.
        if (ours && !held && status.session_status === "pending") {
          yield* inBackground(sessionId, spawnSession(sessionId, outpostName));
        }
        continue;
      }
      if (status.phase !== "pending") continue;
      // Another worker's outpost.
      if (outpostName === null) continue;
      // Asked only when a session may be sbx's, and kept a minute.
      const ownOutposts = yield* sessionTypes;
      if (ownOutposts === null || !ownOutposts.has(outpostName.toLowerCase())) continue;
      // A session that sleeps or ended waits for Devin to queue its resume; its sandbox is paused.
      if (asleep) continue;
      if ((spec.platform ?? "linux") !== "linux") continue;
      // sbx runs every session in its own sandbox, never in the image Devin built for the outpost.
      if (spec.image || spec.image_build === true) {
        yield* tellWhyNot(
          sessionId,
          "sbx runs this outpost's sessions in its own sandboxes, so it can't use the container image Devin built for it. Turn off the image for this outpost in Devin's environment settings.",
        );
        continue;
      }
      // Devin leaves a session's network policy to the outpost, and sbx's sandboxes don't limit it.
      if (spec.network_policy?.enabled === true) {
        yield* tellWhyNot(
          sessionId,
          "sbx can't limit this session's network access. Turn off its network policy in Devin.",
        );
        continue;
      }
      yield* inBackground(sessionId, spawnSession(sessionId, outpostName));
    }
    if (complete) {
      for (const sessionId of claimedByUs) {
        if (listed.has(sessionId) || dispatching.has(sessionId)) continue;
        if ((notBefore.get(sessionId) ?? 0) > now) continue;
        yield* inBackground(sessionId, settleVanished(sessionId));
      }
    }
  });

  yield* outpostNames;
  yield* Console.log(`outposts: watching Devin's queue as ${acceptorId}`);
  return yield* pass.pipe(
    Effect.catchTags({
      HttpClientError: (error) =>
        Console.error(`outposts: reading Devin's queue failed: ${error.message}`),
      TimeoutError: () => Console.error("outposts: Devin didn't answer in time."),
      SchemaError: (error) =>
        Console.error(
          `outposts: Devin's queue answered in a shape sbx doesn't read: ${error.message}`,
        ),
    }),
    Effect.andThen(Effect.sleep(POLL_EVERY)),
    Effect.forever,
  );
}).pipe(
  Effect.catchTag("DevinRefusedToken", ({ status }) =>
    Effect.andThen(
      Console.error(`outposts: Devin refused the service user's token (HTTP ${status}).`),
      Effect.sync(() => {
        process.exitCode = 1;
      }),
    ),
  ),
);

outposts.pipe(
  Effect.provide(Layer.mergeAll(SbxClient.layer, FetchHttpClient.layer, BunServices.layer)),
  BunRuntime.runMain,
);
