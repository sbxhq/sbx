import { newId, type OrganizationId } from "@sbx/contract";
import { type SQL, sql } from "drizzle-orm";
import { type PgColumn, text, timestamp } from "drizzle-orm/pg-core";
import * as Schema from "effect/Schema";

import { organizations } from "../auth/schema.ts";

export const prefixedId = <Id extends string>(id: Schema.Codec<Id, string>, prefix: string) => {
  const decodeId = Schema.decodeSync(id);
  return text("id")
    .primaryKey()
    .$type<Id>()
    .$defaultFn(() => decodeId(newId(prefix)));
};

export const isOneOf = (pgColumn: PgColumn, literals: ReadonlyArray<string>): SQL =>
  sql`${pgColumn} in (${sql.raw(literals.map((literal) => `'${literal}'`).join(", "))})`;

export const organizationId = () =>
  text("organization_id")
    .notNull()
    .$type<OrganizationId>()
    .references(() => organizations.id);

export const timestamps = () => ({
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
