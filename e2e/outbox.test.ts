import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql/SqlClient";
import * as Crypto from "node:crypto";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { Database } from "../apps/server/src/database/Database.ts";
import { withInvocationDatabase } from "../apps/server/src/database/InvocationDatabase.ts";
import { Outbox } from "../apps/server/src/outbox/Outbox.ts";
import { OutboxJob } from "../apps/server/src/outbox/OutboxJob.ts";
import { OutboxListener } from "../apps/server/src/outbox/OutboxListener.ts";

// A migrated database of its own (`SBX_DATABASE_URL=… bun apps/server/src/database/initialize.ts`);
// each test writes only to queues it names, and deletes them afterwards.
const databaseUrl = process.env["SBX_OUTBOX_TEST_DATABASE_URL"] ?? "";

const TestJob = OutboxJob("OutboxTest", Schema.Struct({ step: Schema.String }));

const runtime = ManagedRuntime.make(Layer.merge(Outbox.layer, Database.layer));
const testQueues: Array<string> = [];

const queueNamed = (name: string) => {
  const queue = `outbox-test:${name}:${Crypto.randomUUID()}`;
  testQueues.push(queue);
  return queue;
};

const run = <A, E>(effect: Effect.Effect<A, E, Outbox | SqlClient>) =>
  runtime.runPromise(effect.pipe(withInvocationDatabase(Redacted.make(databaseUrl))));

const enqueue = (queue: string, step: string) =>
  Outbox.use((outbox) =>
    outbox.enqueue(TestJob, {
      queue,
      deduplicationKey: step,
      organizationId: null,
      payload: { step },
    }),
  );

/** Claims every due job, and answers the claims in `queue` with each job's step. */
const claimsIn = Effect.fnUntraced(function* (queue: string, claimedBy: string) {
  const outbox = yield* Outbox;
  const sql = yield* SqlClient;
  const claims = yield* outbox.claim(claimedBy, 100);
  const queuedSteps = yield* sql<{ id: string; step: string }>`
    select id, payload->>'step' as step from outbox where queue = ${queue}`.pipe(Effect.orDie);
  return claims.flatMap((jobClaim) => {
    const queuedStep = queuedSteps.find((candidate) => candidate.id === jobClaim.jobId);
    if (queuedStep === undefined) return [];
    return [{ ...jobClaim, step: queuedStep.step }];
  });
});

/** Ends a claim's lease, as two minutes passing would. */
const expireLease = (queue: string) =>
  SqlClient.use(
    (sql) => sql`update outbox set claim_expires_at = now() where queue = ${queue}`,
  ).pipe(Effect.orDie);

/** Ends a failed job's backoff, as its wait passing would. */
const endBackoff = (queue: string) =>
  SqlClient.use((sql) => sql`update outbox set available_at = now() where queue = ${queue}`).pipe(
    Effect.orDie,
  );

afterAll(async () => {
  if (databaseUrl !== "" && testQueues.length > 0) {
    await run(
      SqlClient.use((sql) => sql`delete from outbox where queue in ${sql.in(testQueues)}`).pipe(
        Effect.orDie,
      ),
    );
  }
  await runtime.dispose();
});

describe.runIf(databaseUrl !== "")("the outbox", () => {
  it("runs a queue's jobs one at a time, in order, and stores a repeated enqueue once", async () => {
    const queue = queueNamed("order");
    const otherQueue = queueNamed("other");
    await run(
      Effect.gen(function* () {
        yield* enqueue(queue, "first");
        yield* enqueue(queue, "second");
        yield* enqueue(queue, "first");
        yield* enqueue(otherQueue, "alone");
        const outbox = yield* Outbox;

        const firstClaims = yield* claimsIn(queue, "dispatcher-1");
        expect(firstClaims.map((jobClaim) => jobClaim.step)).toEqual(["first"]);
        // The other queue's job was claimed by the same dispatch: its lease keeps it from a second.
        expect(yield* claimsIn(otherQueue, "dispatcher-1")).toEqual([]);
        const [firstClaim] = firstClaims;
        if (firstClaim === undefined) throw new Error("No claim");

        // Started, the job holds its queue; completed, it lets the next one go.
        expect(Option.isSome(yield* outbox.start(firstClaim))).toBe(true);
        expect(yield* claimsIn(queue, "dispatcher-2")).toEqual([]);
        expect(yield* outbox.complete(firstClaim)).toBe(true);
        expect((yield* claimsIn(queue, "dispatcher-2")).map((jobClaim) => jobClaim.step)).toEqual([
          "second",
        ]);
      }),
    );
  });

  it("fences every write by the claim, so an expired claim can't finish a newer one", async () => {
    const queue = queueNamed("fence");
    await run(
      Effect.gen(function* () {
        const outbox = yield* Outbox;
        yield* enqueue(queue, "only");
        const [staleClaim] = yield* claimsIn(queue, "dispatcher-1");
        if (staleClaim === undefined) throw new Error("No claim");
        expect(staleClaim.attempt).toBe(1);

        // Its instance never started it, so the lease runs out and another dispatch claims it.
        yield* expireLease(queue);
        const [currentClaim] = yield* claimsIn(queue, "dispatcher-2");
        if (currentClaim === undefined) throw new Error("No second claim");
        expect(currentClaim.attempt).toBe(2);
        expect(currentClaim.instanceId).toBe(`${staleClaim.instanceId}-attempt-2`);

        expect(Option.isNone(yield* outbox.start(staleClaim))).toBe(true);
        expect(yield* outbox.complete(staleClaim)).toBe(false);
        expect(yield* outbox.fail(staleClaim)).toBe("rescheduled");
        expect(Option.isSome(yield* outbox.start(currentClaim))).toBe(true);
        expect(yield* outbox.complete(currentClaim)).toBe(true);
      }),
    );
  });

  it("runs a failed job again after its backoff, and parks it after the last attempt", async () => {
    const queue = queueNamed("backoff");
    await run(
      Effect.gen(function* () {
        const outbox = yield* Outbox;
        yield* enqueue(queue, "failing");
        for (let attempt = 1; attempt < outbox.maxAttempts; attempt++) {
          const [jobClaim] = yield* claimsIn(queue, `dispatcher-${attempt}`);
          if (jobClaim === undefined) throw new Error(`No claim for attempt ${attempt}`);
          expect(jobClaim.attempt).toBe(attempt);
          yield* outbox.start(jobClaim);
          expect(yield* outbox.fail(jobClaim)).toBe("rescheduled");
          // Waiting out its backoff, the job holds its queue but can't be claimed.
          expect(yield* claimsIn(queue, "too-early")).toEqual([]);
          yield* endBackoff(queue);
        }
        const [lastClaim] = yield* claimsIn(queue, "dispatcher-last");
        if (lastClaim === undefined) throw new Error("No last claim");
        expect(lastClaim.attempt).toBe(outbox.maxAttempts);
        expect(yield* outbox.fail(lastClaim)).toBe("parked");
      }),
    );
  });

  it("orders writers to one queue by commit, tells the listener only after commit, and doesn't hold other queues", async () => {
    const queue = queueNamed("writers");
    const otherQueue = queueNamed("writers-other");
    const committed: Array<string> = [];
    const listenerOf = (name: string) => ({ jobsEnqueued: () => committed.push(name) });
    await run(
      Effect.gen(function* () {
        const outbox = yield* Outbox;
        const holding = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const first = yield* Effect.forkChild(
          Effect.gen(function* () {
            yield* enqueue(queue, "first");
            yield* Deferred.succeed(holding, undefined);
            yield* Deferred.await(release);
          }).pipe(
            outbox.withTransaction,
            Effect.provideService(OutboxListener, listenerOf("first")),
          ),
        );
        yield* Deferred.await(holding);
        const second = yield* Effect.forkChild(
          enqueue(queue, "second").pipe(
            Effect.provideService(OutboxListener, listenerOf("second")),
          ),
        );
        // Another queue's writer goes ahead while the first transaction is open.
        yield* enqueue(otherQueue, "other").pipe(
          Effect.provideService(OutboxListener, listenerOf("other")),
        );
        yield* Effect.sleep("200 millis");
        expect(committed).toEqual(["other"]);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);
        expect(committed).toEqual(["other", "first", "second"]);

        const rolledBack = Effect.gen(function* () {
          yield* enqueue(otherQueue, "rolled-back");
          return yield* Effect.fail("roll back");
        }).pipe(
          outbox.withTransaction,
          Effect.provideService(OutboxListener, listenerOf("rolled-back")),
        );
        yield* Effect.exit(rolledBack);
        expect(committed).not.toContain("rolled-back");
      }),
    );
  });
});
