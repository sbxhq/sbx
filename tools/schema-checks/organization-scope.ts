import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

export const tableNames = (schema: Record<string, unknown>): Array<string> =>
  Object.values(schema)
    .filter((value): value is PgTable => is(value, PgTable))
    .map((table) => getTableConfig(table).name);

export const tablesWithoutOrganization = (
  schema: Record<string, unknown>,
  exempt: ReadonlyMap<string, string>,
): Array<string> =>
  Object.values(schema)
    .filter((value): value is PgTable => is(value, PgTable))
    .map(getTableConfig)
    .filter((table) => !exempt.has(table.name))
    .filter((table) => !table.columns.some((column) => column.name === "organization_id"))
    .map((table) => table.name);
