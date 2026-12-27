import { pgTable, text } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vite-plus/test";

import * as schema from "@sbx/server/database/schema";
import { misnamedForeignKeys } from "./misnamed-foreign-keys.ts";

const EXEMPT = new Map([["invitations.inviter_id", "Better Auth names this column"]]);

describe("foreign key names", () => {
  it("a column holding another table's id is named after that table", () => {
    expect(misnamedForeignKeys(schema, EXEMPT)).toEqual([]);
  });

  it("every exempt column is still misnamed", () => {
    expect(misnamedForeignKeys(schema, new Map())).toEqual([...EXEMPT.keys()]);
  });

  it("reports a column named after something else", () => {
    const owners = pgTable("owners", { id: text("id").primaryKey() });
    const pets = pgTable("pets", {
      id: text("id").primaryKey(),
      ownerId: text("owner_id").references(() => owners.id),
      adoptedByOwnerId: text("adopted_by_owner_id").references(() => owners.id),
      keeper: text("keeper").references(() => owners.id),
    });
    expect(misnamedForeignKeys({ owners, pets }, new Map())).toEqual(["pets.keeper"]);
  });

  it("reads the singular of a table ending in -xes", () => {
    const sandboxes = pgTable("sandboxes", { id: text("id").primaryKey() });
    const events = pgTable("events", {
      id: text("id").primaryKey(),
      sandboxId: text("sandbox_id").references(() => sandboxes.id),
    });
    expect(misnamedForeignKeys({ sandboxes, events }, new Map())).toEqual([]);
  });
});
