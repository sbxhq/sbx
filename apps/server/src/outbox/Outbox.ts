import { type DeadLetterId, JobId, newId, type OrganizationId } from "@sbx/contract";
import { and, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql/SqlClient";
import { isSqlError } from "effect/sql/SqlError";

import { Database } from "../database/Database.ts";
import { attemptInstanceIdOf, type OutboxJob, retryInstanceIdOf } from "./OutboxJob.ts";
import { OutboxListener } from "./OutboxListener.ts";
import { outbox } from "./schema.ts";

/** How long a completed job is kept, so a repeated enqueue of it still finds it and does nothing. */
const RETENTION = sql`interval '7 days'`;

/** Attempts a job gets before it is parked as a dead letter, unless `SBX_OUTBOX_MAX_ATTEMPTS` says otherwise. */
const MAX_ATTEMPTS = 5;
/** The wait before a failed job's next attempt, unless `SBX_OUTBOX_RETRY_BASE` says otherwise: doubled per attempt, up to the cap. */
const RETRY_BASE = Duration.seconds(30);
const RETRY_CAP = Duration.minutes(10);

const decodeClaims = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: JobId, instance_id: Schema.String, attempts: Schema.Int })),
);
const decodeStartedJobs = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: JobId,
      instance_id: Schema.String,
      attempts: Schema.Int,
      claimed_by: Schema.String,
    }),
  ),
);

/** Fences every write that finishes or releases an attempt. */
export const JobClaim = Schema.Struct({
  jobId: JobId,
  claimedBy: Schema.String,
  attempt: Schema.Int,
});
export type JobClaim = typeof JobClaim.Type;

const newJobId = () => Schema.decodeSync(JobId)(newId("job"));

/** A job as it is stored, which a dead letter keeps to enqueue it again. */
export type StoredJob = {
  readonly kind: string;
  readonly queue: string;
  readonly deduplicationKey: string;
  readonly instanceId: string;
  readonly organizationId: OrganizationId | null;
  readonly payload: Schema.Json;
};

/** Whose claim a write finishes: it changes the row only while that claim is the job's latest. */
const ownsClaim = (jobClaim: JobClaim) =>
  and(
    eq(outbox.id, jobClaim.jobId),
    eq(outbox.claimedBy, jobClaim.claimedBy),
    eq(outbox.attempts, jobClaim.attempt),
    isNull(outbox.completedAt),
  );

export class Outbox extends Context.Service<Outbox>()("@sbx/server/outbox/Outbox", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const client = yield* SqlClient;
    // Small values let a local run park a failing job in minutes.
    const maxAttempts = yield* Config.Int("SBX_OUTBOX_MAX_ATTEMPTS").pipe(
      Config.withDefault(MAX_ATTEMPTS),
      Effect.orDie,
    );
    const retryBase = yield* Config.Duration("SBX_OUTBOX_RETRY_BASE").pipe(
      Config.withDefault(RETRY_BASE),
      Effect.orDie,
    );

    const withTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      client.withTransaction(effect).pipe(Effect.catchIf(isSqlError, Effect.die));

    const insertJob = Effect.fnUntraced(
      function* (storedJob: StoredJob, jobId: JobId, deadLetterId: DeadLetterId | null) {
        // A position is taken before commit, so writers to one queue go one at a time: a later job
        // can't become visible while an earlier one is still uncommitted, or be claimed before it.
        // oxlint-disable-next-line sbx/no-raw-sql -- a queue has no row to lock until its first job is in, so writers to it take an advisory lock on its name
        yield* client`select pg_advisory_xact_lock(hashtextextended(${storedJob.queue}, 0))`;
        yield* database
          .insert(outbox)
          .values({ id: jobId, ...storedJob, deadLetterId })
          .onConflictDoNothing({ target: [outbox.queue, outbox.kind, outbox.deduplicationKey] });
        const listener = yield* OutboxListener;
        yield* client.afterCommit(Effect.sync(listener.jobsEnqueued));
      },
      withTransaction,
      Effect.orDie,
    );

    /** Enqueuing the same kind and deduplication key in a queue again stores nothing. */
    const enqueue = Effect.fn("Outbox.enqueue")(function* <Kind extends string, Payload, Encoded>(
      outboxJob: OutboxJob<Kind, Payload, Encoded>,
      job: {
        readonly queue: string;
        readonly deduplicationKey: string;
        /** Whom a job that keeps failing is parked for; none drops it, for a job a reconcile sends again. */
        readonly organizationId: OrganizationId | null;
        readonly payload: Payload;
      },
    ) {
      const id = newJobId();
      const payload = yield* Schema.encodeEffect(Schema.toCodecJson(outboxJob.payload))(
        job.payload,
      ).pipe(Effect.orDie);
      yield* insertJob(
        {
          kind: outboxJob.kind,
          queue: job.queue,
          deduplicationKey: job.deduplicationKey,
          instanceId: outboxJob.instanceIdOf(job.payload) ?? id,
          organizationId: job.organizationId,
          payload,
        },
        id,
        null,
      );
    });

    const requeue = Effect.fn("Outbox.requeue")(function* (
      storedJob: StoredJob,
      attempt: number,
      deadLetterId: DeadLetterId,
    ) {
      yield* insertJob(
        {
          ...storedJob,
          deduplicationKey: `${storedJob.deduplicationKey}:retry-${attempt}`,
          instanceId: retryInstanceIdOf(storedJob.instanceId, attempt),
        },
        newJobId(),
        deadLetterId,
      );
    });

    /** The two-minute lease bounds how long an attempt may take to start before it is claimed again. */
    const claim = Effect.fn("Outbox.claim")(function* (claimedBy: string, limit: number) {
      // oxlint-disable-next-line sbx/no-raw-sql -- claiming the heads of the queues is one statement (a CTE with `for update skip locked`, then `update … from … returning`), so two dispatchers never claim one job
      const claimedJobs = yield* client`
        with due as (
          select job.id from outbox job
          where job.completed_at is null
            and job.started_at is null
            and job.available_at <= now()
            and (job.claim_expires_at is null or job.claim_expires_at <= now())
            and not exists (
              select 1 from outbox earlier
              where earlier.queue = job.queue and earlier.completed_at is null
                and earlier.position < job.position
            )
          order by job.position
          limit ${limit}
          for update skip locked
        )
        update outbox job
        set attempts = job.attempts + 1, claimed_by = ${claimedBy},
          claim_expires_at = now() + interval '2 minutes'
        from due where job.id = due.id
        returning job.id, job.instance_id, job.attempts`.pipe(
        Effect.flatMap(decodeClaims),
        Effect.orDie,
      );
      return claimedJobs.map((claimedJob) => ({
        jobId: claimedJob.id,
        claimedBy,
        attempt: claimedJob.attempts,
        instanceId: attemptInstanceIdOf(claimedJob.instance_id, claimedJob.attempts),
      }));
    });

    /**
     * The started jobs whose Workflow instance the dispatcher should look at again, in case it
     * errored or was terminated; each comes back once per lease. Counts no attempt.
     */
    const inspect = Effect.fn("Outbox.inspect")(function* (limit: number) {
      // oxlint-disable-next-line sbx/no-raw-sql -- one statement, as in claim: `for update skip locked` in a CTE, then `update … from … returning`
      const startedJobs = yield* client`
        with due as (
          select id from outbox
          where completed_at is null and started_at is not null
            and (claim_expires_at is null or claim_expires_at <= now())
          order by position
          limit ${limit}
          for update skip locked
        )
        update outbox job set claim_expires_at = now() + interval '2 minutes'
        from due where job.id = due.id
        returning job.id, job.instance_id, job.attempts, job.claimed_by`.pipe(
        Effect.flatMap(decodeStartedJobs),
        Effect.orDie,
      );
      return startedJobs.map((startedJob) => ({
        jobId: startedJob.id,
        claimedBy: startedJob.claimed_by,
        attempt: startedJob.attempts,
        instanceId: attemptInstanceIdOf(startedJob.instance_id, startedJob.attempts),
      }));
    });

    const start = Effect.fn("Outbox.start")(function* (jobClaim: JobClaim) {
      const [startedJob] = yield* database
        .update(outbox)
        .set({ startedAt: sql`coalesce(${outbox.startedAt}, now())`, claimExpiresAt: null })
        .where(ownsClaim(jobClaim))
        .returning({
          kind: outbox.kind,
          queue: outbox.queue,
          deduplicationKey: outbox.deduplicationKey,
          instanceId: outbox.instanceId,
          organizationId: outbox.organizationId,
          payload: outbox.payload,
          deadLetterId: outbox.deadLetterId,
        });
      return Option.fromNullishOr(startedJob);
    }, Effect.orDie);

    const isStarted = Effect.fn("Outbox.isStarted")(function* (jobClaim: JobClaim) {
      const [startedJob] = yield* database
        .select({ id: outbox.id })
        .from(outbox)
        .where(and(ownsClaim(jobClaim), isNotNull(outbox.startedAt)));
      return startedJob !== undefined;
    }, Effect.orDie);

    const complete = Effect.fn("Outbox.complete")(function* (jobClaim: JobClaim) {
      const completedJobs = yield* database
        .update(outbox)
        .set({ completedAt: sql`now()`, claimExpiresAt: null })
        .where(ownsClaim(jobClaim))
        .returning({ id: outbox.id });
      return completedJobs.length > 0;
    }, Effect.orDie);

    /**
     * Releases a failed attempt: the job is claimed again after its backoff, or, after
     * `maxAttempts`, answers `parked` for the caller to park it and complete it. Changes nothing
     * when the claim isn't the latest.
     */
    const fail = Effect.fn("Outbox.fail")(function* (jobClaim: JobClaim) {
      if (jobClaim.attempt >= maxAttempts) return "parked" as const;
      const backoffSeconds = Duration.toSeconds(
        Duration.min(Duration.times(retryBase, 2 ** (jobClaim.attempt - 1)), RETRY_CAP),
      );
      yield* database
        .update(outbox)
        .set({
          startedAt: null,
          claimedBy: null,
          claimExpiresAt: null,
          availableAt: sql`now() + make_interval(secs => ${backoffSeconds})`,
        })
        .where(ownsClaim(jobClaim));
      return "rescheduled" as const;
    }, Effect.orDie);

    const runningInstanceOf = Effect.fn("Outbox.runningInstanceOf")(function* (queue: string) {
      const [runningJob] = yield* database
        .select({ instanceId: outbox.instanceId, attempts: outbox.attempts })
        .from(outbox)
        .where(
          and(eq(outbox.queue, queue), isNull(outbox.completedAt), isNotNull(outbox.startedAt)),
        )
        .orderBy(outbox.position)
        .limit(1);
      return Option.map(Option.fromNullishOr(runningJob), (job) =>
        attemptInstanceIdOf(job.instanceId, job.attempts),
      );
    }, Effect.orDie);

    /** Whether a job of the queue is still waiting or running. */
    const hasUnfinishedJob = Effect.fn("Outbox.hasUnfinishedJob")(function* (queue: string) {
      const [unfinishedJob] = yield* database
        .select({ id: outbox.id })
        .from(outbox)
        .where(and(eq(outbox.queue, queue), isNull(outbox.completedAt)))
        .limit(1);
      return unfinishedJob !== undefined;
    }, Effect.orDie);

    /** Whether the job stored under this key is still waiting or running; not when none is stored. */
    const isUnfinished = Effect.fn("Outbox.isUnfinished")(function* (
      { kind }: { readonly kind: string },
      job: { readonly queue: string; readonly deduplicationKey: string },
    ) {
      const [unfinishedJob] = yield* database
        .select({ id: outbox.id })
        .from(outbox)
        .where(
          and(
            eq(outbox.queue, job.queue),
            eq(outbox.kind, kind),
            eq(outbox.deduplicationKey, job.deduplicationKey),
            isNull(outbox.completedAt),
          ),
        );
      return unfinishedJob !== undefined;
    }, Effect.orDie);

    const prune = Effect.fn("Outbox.prune")(function* () {
      yield* database.delete(outbox).where(lt(outbox.completedAt, sql`now() - ${RETENTION}`));
    }, Effect.orDie);

    return {
      maxAttempts,
      withTransaction,
      enqueue,
      requeue,
      claim,
      inspect,
      start,
      isStarted,
      complete,
      fail,
      runningInstanceOf,
      hasUnfinishedJob,
      isUnfinished,
      prune,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);
  static readonly layer = this.layerNoDeps.pipe(Layer.provide(Database.layer));
}
