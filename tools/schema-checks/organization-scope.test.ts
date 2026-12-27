import { pgTable, text } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vite-plus/test";

import * as schema from "@sbx/server/database/schema";
import { tableNames, tablesWithoutOrganization } from "./organization-scope.ts";

const EXEMPT = new Map([
  ["users", "a person can belong to several organizations"],
  ["sessions", "belongs to a person; the active organization is a field"],
  ["accounts", "a person's sign-in credentials"],
  ["verifications", "Better Auth's one-time tokens"],
  ["organizations", "the organization itself"],
  ["api_keys", "a person's tokens"],
  ["device_codes", "a person's sign-in on a device, waiting for them to approve it"],
  ["rate_limits", "Better Auth's request counts, by client address and path"],
  ["providers", "the providers sbx can talk to, the same for every organization"],
  ["services", "the services where sbx can make resources, the same for every organization"],
]);

describe("organization scope", () => {
  it("every table has organization_id unless it is listed as exempt with a reason", () => {
    expect(tablesWithoutOrganization(schema, EXEMPT)).toEqual([]);
  });

  it("every exempt table still exists", () => {
    const names = new Set(tableNames(schema));
    expect([...EXEMPT.keys()].filter((name) => !names.has(name))).toEqual([]);
  });

  it("reports a table without organization_id", () => {
    const sandboxes = pgTable("sandboxes", { id: text("id").primaryKey() });
    expect(tablesWithoutOrganization({ ...schema, sandboxes }, EXEMPT)).toEqual(["sandboxes"]);
  });
});
