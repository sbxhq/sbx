import * as PgClient from "@effect/sql-pg/PgClient";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
// oxlint-disable-next-line sbx/no-shared-lookups -- each invocation makes its own gate
import * as Semaphore from "effect/Semaphore";
import { ConnectionError, SqlError } from "effect/sql/SqlError";
import * as Pg from "pg";

import { AuthPoolCloseFailed } from "../auth/errors.ts";

/**
 * Cloudflare's documented pool size behind Hyperdrive. A ceiling, not an allocation: a second
 * connection opens only while two statements are in flight.
 */
const MAX_CONNECTIONS = 5;

/** One dial, bounded by the driver: interrupting a fiber doesn't free the socket it dials. */
const CONNECT_TIMEOUT = Duration.seconds(10);

/**
 * A statement came after the request, tick or Workflow run that owned the connection ended.
 *
 * @public Exported Effects fail with it, so their declarations have to name it.
 */
export class InvocationDatabaseClosed extends Schema.TaggedError<InvocationDatabaseClosed>()(
  "InvocationDatabaseClosed",
  { message: Schema.String },
) {}

const closedError = () =>
  new InvocationDatabaseClosed({
    message:
      "The database connection is closed: this call outlived the request, tick or Workflow run that owned it.",
  });

type OpenConnections = {
  readonly scope: Scope.Closeable;
  readonly postgres: typeof PgClient.PgClient.Service;
  readonly authPool: Pg.Pool;
};

type ConnectionsState = Data.TaggedEnum<{
  Cold: {};
  Open: { readonly connections: OpenConnections };
  Closed: {};
}>;
const ConnectionsState = Data.taggedEnum<ConnectionsState>();

/**
 * The Postgres connections of one invocation (an HTTP request, a scheduled tick, a Workflow run):
 * Effect's client and Better Auth's node-postgres pool. Opened on the first statement, closed at
 * the invocation's end, and refused after it, since workerd ties a socket to the invocation that
 * opened it.
 */
export type InvocationConnections = {
  readonly postgres: Effect.Effect<typeof PgClient.PgClient.Service, InvocationDatabaseClosed>;
  readonly authPool: Effect.Effect<Pg.Pool, InvocationDatabaseClosed>;
  /** Safe when nothing was opened, and safe to run twice. */
  readonly close: Effect.Effect<void>;
};

/** The current invocation's connections; none outside one, where no socket may be opened. */
export const InvocationDatabase = Context.Reference<InvocationConnections | null>(
  "@sbx/server/database/InvocationDatabase",
  { defaultValue: () => null },
);

const openAuthPool = (databaseUrl: Redacted.Redacted) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const openedPool = new Pg.Pool({
        connectionString: Redacted.value(databaseUrl),
        application_name: "sbx-server-auth",
        max: MAX_CONNECTIONS,
        connectionTimeoutMillis: Duration.toMillis(CONNECT_TIMEOUT),
      });
      // A dropped idle connection is the next query's failure; unheard, it would end the process.
      openedPool.on("error", () => undefined);
      return openedPool;
    }),
    (openedPool) =>
      Effect.tryPromise({
        try: () => openedPool.end(),
        catch: (cause) => new AuthPoolCloseFailed({ cause }),
      }).pipe(Effect.ignore),
  );

export const makeInvocationConnections = (
  databaseUrl: Redacted.Redacted,
): InvocationConnections => {
  let state: ConnectionsState = ConnectionsState.Cold();
  // Orders the first open against a close, so neither orphans a pool.
  const gate = Semaphore.makeUnsafe(1);

  const open = gate.withPermits(1)(
    Effect.suspend(() => {
      if (ConnectionsState.$is("Open")(state)) return Effect.succeed(state.connections);
      if (ConnectionsState.$is("Closed")(state)) return Effect.fail(closedError());
      return Effect.uninterruptible(
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          // Neither dials: Effect's pool connects on its first statement, node-postgres on its first query.
          const postgres = yield* PgClient.make({
            url: databaseUrl,
            applicationName: "sbx-server",
            maxConnections: MAX_CONNECTIONS,
            connectTimeout: CONNECT_TIMEOUT,
          }).pipe(
            Effect.provideService(Reactivity.Reactivity, yield* Reactivity.make),
            Scope.provide(scope),
            Effect.orDie,
          );
          const authPool = yield* openAuthPool(databaseUrl).pipe(Scope.provide(scope));
          const connections = { scope, postgres, authPool };
          state = ConnectionsState.Open({ connections });
          return connections;
        }),
      );
    }),
  );

  return {
    postgres: Effect.map(open, (connections) => connections.postgres),
    authPool: Effect.map(open, (connections) => connections.authPool),
    close: gate.withPermits(1)(
      Effect.suspend(() => {
        const previous = state;
        state = ConnectionsState.Closed();
        if (!ConnectionsState.$is("Open")(previous)) return Effect.void;
        return Scope.close(previous.connections.scope, Exit.void);
      }),
    ),
  };
};

const invocationConnections = Effect.service(InvocationDatabase).pipe(
  Effect.filterOrElse(
    (connections) => connections !== null,
    () => Effect.die("The database was used outside a request, tick or Workflow run."),
  ),
);

/** This invocation's Postgres client; a closed invocation's is a `SqlError` naming why. */
export const invocationPostgres = Effect.flatMap(invocationConnections, (connections) =>
  connections.postgres.pipe(
    Effect.mapError(
      (closed) =>
        new SqlError({ reason: new ConnectionError({ cause: closed, message: closed.message }) }),
    ),
  ),
);

export const invocationAuthPool = Effect.flatMap(invocationConnections, (connections) =>
  connections.authPool.pipe(Effect.orDie),
);

export const withInvocationDatabase =
  (databaseUrl: Redacted.Redacted) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const connections = makeInvocationConnections(databaseUrl);
      return effect.pipe(
        Effect.provideService(InvocationDatabase, connections),
        Effect.ensuring(connections.close),
      );
    });
