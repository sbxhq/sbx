import { migrate } from "drizzle-orm/effect-postgres/migrator";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Url from "node:url";

import { Database } from "./Database.ts";
import { withInvocationDatabase } from "./InvocationDatabase.ts";

/**
 * Brings the database up to the newest migration in `apps/server/drizzle/`. Run before the
 * Worker starts (`bun run dev`, a deployment), so no request waits on, or races, a migration.
 * It reads only the database URL, so a deployment migrates without the server's other secrets.
 */
const migrationsFolder = Url.fileURLToPath(new URL("../../drizzle", import.meta.url));

const initialize = Effect.gen(function* () {
  const databaseUrl = yield* Config.Redacted("SBX_DATABASE_URL");
  const database = yield* Database;
  yield* migrate(database, { migrationsFolder }).pipe(withInvocationDatabase(databaseUrl));
});

// oxlint-disable-next-line sbx/no-promise-code -- a Bun script's entry: the process waits for the migration and fails with it
await initialize.pipe(Effect.provide(Database.layer), Effect.runPromise);
