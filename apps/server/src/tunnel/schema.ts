import { SandboxId, TunnelId } from "@sbx/contract";
import { boolean, integer, pgTable, text } from "drizzle-orm/pg-core";

import { organizationId, prefixedId, timestamps } from "../database/columns.ts";
import { sandboxes } from "../sandbox/schema.ts";

/**
 * A sandbox's tunnel. Its hostnames are named after `label`, random, so a sandbox's id doesn't lead
 * to them. The row goes with its sandbox; a tunnel left without one is a leak the hourly sweep
 * removes.
 */
export const tunnels = pgTable("tunnels", {
  id: prefixedId(TunnelId, "tunnel"),
  organizationId: organizationId(),
  sandboxId: text("sandbox_id")
    .$type<SandboxId>()
    .notNull()
    .unique()
    .references(() => sandboxes.id, { onDelete: "cascade" }),
  /** The tunnel's id at Cloudflare, once made. */
  cloudflareTunnelId: text("cloudflare_tunnel_id"),
  label: text("label").notNull().unique(),
  /** The app's ports the tunnel routes, as last opened: its hostnames, counted against the cap. */
  ports: integer("ports").array().notNull().default([]),
  /**
   * Whether its connector registered since it was last opened. Previews use the tunnel only then,
   * so one whose connector didn't come up leaves them on the provider.
   */
  connected: boolean("connected").notNull().default(false),
  ...timestamps(),
});
