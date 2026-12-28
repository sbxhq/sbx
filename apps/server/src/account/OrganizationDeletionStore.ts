import type { OrganizationId } from "@sbx/contract";
import { eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Database } from "../database/Database.ts";
import { Outbox } from "../outbox/Outbox.ts";
import {
  OrganizationDeletion,
  OrganizationDeletionJob,
  organizationDeletionQueueOf,
} from "./OrganizationDeletion.ts";
import { organizationDeletions } from "./schema.ts";

/** The organizations being deleted: what the request records, the passes read and finish. */
export class OrganizationDeletionStore extends Context.Service<OrganizationDeletionStore>()(
  "@sbx/server/account/OrganizationDeletionStore",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const outbox = yield* Outbox;

      /** A pass, keyed so that each one asked for in the same minute runs once. */
      const queuePass = Effect.fn("OrganizationDeletionStore.queuePass")(function* (
        organizationId: OrganizationId,
        passKey: string,
      ) {
        yield* outbox.enqueue(OrganizationDeletionJob, {
          queue: organizationDeletionQueueOf(organizationId),
          deduplicationKey: passKey,
          // Nobody is left to see a dead letter; the next minute sends another pass.
          organizationId: null,
          payload: OrganizationDeletion.make({ organizationId }),
        });
      });

      /** Recorded and its first pass queued together; asking again changes nothing. */
      const request = Effect.fn("OrganizationDeletionStore.request")(function* (
        organizationId: OrganizationId,
      ) {
        yield* Effect.gen(function* () {
          yield* database
            .insert(organizationDeletions)
            .values({ organizationId })
            .onConflictDoNothing()
            .pipe(Effect.orDie);
          yield* queuePass(organizationId, "requested");
        }).pipe(outbox.withTransaction);
      });

      const pending = database
        .select({ organizationId: organizationDeletions.organizationId })
        .from(organizationDeletions)
        .pipe(
          Effect.orDie,
          Effect.map((deletions) => deletions.map((deletion) => deletion.organizationId)),
        );

      /** When its deletion was asked for; null once the organization is gone. */
      const requestedAt = Effect.fn("OrganizationDeletionStore.requestedAt")(function* (
        organizationId: OrganizationId,
      ) {
        const [pendingDeletion] = yield* database
          .select({ createdAt: organizationDeletions.createdAt })
          .from(organizationDeletions)
          .where(eq(organizationDeletions.organizationId, organizationId))
          .pipe(Effect.orDie);
        return pendingDeletion?.createdAt ?? null;
      });

      /** Run in the transaction that deletes the organization's row, or to drop the deletion. */
      const finish = Effect.fn("OrganizationDeletionStore.finish")(function* (
        organizationId: OrganizationId,
      ) {
        yield* database
          .delete(organizationDeletions)
          .where(eq(organizationDeletions.organizationId, organizationId))
          .pipe(Effect.orDie);
      });

      /** The minute's pass, unless the last one is still waiting: a failing pass backs off. */
      const resume = Effect.fn("OrganizationDeletionStore.resume")(function* (
        organizationId: OrganizationId,
        minute: number,
      ) {
        if (yield* outbox.hasUnfinishedJob(organizationDeletionQueueOf(organizationId))) return;
        yield* queuePass(organizationId, `pass:${minute}`);
      });

      return { request, resume, pending, requestedAt, finish };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Outbox.layer),
    Layer.provide(Database.layer),
  );
}
