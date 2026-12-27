import { Unhealthy } from "@sbx/contract";
import { sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Database } from "../database/Database.ts";

export class Health extends Context.Service<Health>()("@sbx/server/health/Health", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    // oxlint-disable-next-line sbx/no-raw-sql -- a probe of the connection reads no table, so there is no query to build
    const check = database.execute(sql`SELECT 1`).pipe(
      Effect.asVoid,
      Effect.tapCause((cause) =>
        Effect.logWarning("The database didn't answer the health check", cause),
      ),
      Effect.catch(() => new Unhealthy({ database: "unreachable" })),
      Effect.withSpan("Health.check"),
    );
    return { check };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(Database.layer));
}
