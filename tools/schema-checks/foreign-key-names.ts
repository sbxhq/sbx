import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

const singular = (tableName: string) => {
  if (tableName.endsWith("xes")) return tableName.slice(0, -2);
  if (tableName.endsWith("ies")) return `${tableName.slice(0, -3)}y`;
  return tableName.replace(/s$/, "");
};

/**
 * Each foreign key column that isn't named after the table it points at, as `table.column`: a
 * column holding a `connections` id ends in `connection_id` (`created_by_user_id` is fine).
 */
export const misnamedForeignKeys = (
  schema: Record<string, unknown>,
  exempt: ReadonlyMap<string, string>,
): Array<string> =>
  Object.values(schema)
    .filter((value): value is PgTable => is(value, PgTable))
    .map(getTableConfig)
    .flatMap((table) =>
      table.foreignKeys.flatMap((foreignKey) => {
        const reference = foreignKey.reference();
        const expectedSuffix = `${singular(getTableConfig(reference.foreignTable).name)}_id`;
        return reference.columns
          .filter(
            (column) =>
              column.name !== expectedSuffix && !column.name.endsWith(`_${expectedSuffix}`),
          )
          .map((column) => `${table.name}.${column.name}`)
          .filter((qualifiedName) => !exempt.has(qualifiedName));
      }),
    );
