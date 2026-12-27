import * as PgClient from "@effect/sql-pg/PgClient";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import { invocationPostgres } from "./InvocationDatabase.ts";

const invocationConnection = Effect.flatMap(invocationPostgres, (postgres) => postgres.reserve);

const PgJson = Statement.custom<PgClient.PgCustom>("PgJson");

/**
 * A Postgres client built once per isolate that holds no socket: each statement and transaction
 * runs on a connection of the current invocation's own pool (`InvocationDatabase`).
 */
const json: PgClient.PgClient["json"] = (value) =>
  Statement.fragment([PgJson(value, undefined, undefined)]);

/** Outside any transaction, as listen and notify are; nothing in sbx calls it. */
const queryTextValues: PgClient.PgClient["queryTextValues"] = (sql, params) =>
  Effect.flatMap(invocationPostgres, (postgres) => postgres.queryTextValues(sql, params));

const makeRequestClient = Effect.gen(function* () {
  const sqlClient = yield* SqlClient.make({
    driver: "pg",
    acquirer: invocationConnection,
    transactionAcquirer: invocationConnection,
    compiler: PgClient.makeCompiler(),
    spanAttributes: [["db.system.name", "postgresql"]],
  });
  return Object.assign(sqlClient, {
    [PgClient.TypeId]: PgClient.TypeId,
    config: {},
    json,
    listen: (channel: string) =>
      Effect.flatMap(invocationPostgres, (postgres) => postgres.listen(channel)),
    notify: (channel: string, payload: string) =>
      Effect.flatMap(invocationPostgres, (postgres) => postgres.notify(channel, payload)),
    queryTextValues,
    poolStats: Effect.flatMap(invocationPostgres, (postgres) => postgres.poolStats).pipe(
      Effect.orDie,
    ),
  });
});

export class Database extends Context.Service<Database>()("@sbx/server/database/Database", {
  make: PgDrizzle.makeWithDefaults(),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  /** The client Drizzle and the outbox share, so they share a transaction. */
  static readonly clientLayer = Layer.effectContext(
    Effect.map(makeRequestClient, (requestClient) =>
      Context.make(PgClient.PgClient, requestClient).pipe(
        Context.add(SqlClient.SqlClient, requestClient),
      ),
    ),
  ).pipe(Layer.provide(Reactivity.layer));

  static readonly layer = this.layerNoDeps.pipe(Layer.provideMerge(this.clientLayer));
}
