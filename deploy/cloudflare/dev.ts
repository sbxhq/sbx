import { context, type Plugin } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import { once } from "node:events";
import * as FileSystem from "node:fs";
import * as Path from "node:path";

import { serverBindings } from "./ingress/bindings.ts";

/**
 * Local development: migrates the database, then runs the Worker in Miniflare (workerd, with both
 * Workflows) on the server's port, rebuilding on every change, and fires the minute's Cron
 * Trigger, which Miniflare leaves to its caller.
 */
const directory = import.meta.dirname;
const server = Path.join(directory, "../../apps/server");
const serverEnvFile = Path.join(server, ".env");
// The shell's variables win over the file's, so `SBX_DATABASE_URL=… bun run dev` picks a database.
if (FileSystem.existsSync(serverEnvFile)) process.loadEnvFile(serverEnvFile);

const bindings: Record<string, string> = {};
for (const name of serverBindings) {
  const value = process.env[name];
  if (value !== undefined && value !== "") bindings[name] = value;
}
const databaseUrl = bindings["SBX_DATABASE_URL"];
if (databaseUrl === undefined)
  throw new Error("SBX_DATABASE_URL is not set (bun run infra:up writes it).");
const port = Number(bindings["SBX_PORT"] ?? "8080");

ChildProcess.execFileSync("bun", ["src/database/initialize.ts"], { cwd: server, stdio: "inherit" });

// Each database keeps its own Workflow instances, so none resumes against another's rows.
const persistence = Path.join(
  directory,
  ".wrangler/dev",
  Crypto.createHash("sha256").update(databaseUrl).digest("hex").slice(0, 16),
);
const outfile = Path.join(directory, "dist/worker.mjs");

const optionsOf = () =>
  convertV4MiniflareOptions({
    name: "sbx",
    // The controllers container reaches the API at host.docker.internal.
    host: "::",
    port,
    cf: false,
    modules: true,
    scriptPath: outfile,
    compatibilityDate: "2026-12-10",
    compatibilityFlags: ["nodejs_compat"],
    resourcePersistencePath: persistence,
    bindings,
    workflows: {
      OPERATIONS: { name: "sbx-operations", className: "Operations" },
      MAINTENANCE: { name: "sbx-maintenance", className: "Maintenance" },
    },
    // It runs no container here: the Compose controllers service runs every account's controller.
    durableObjects: { AGENT_CONTROLLERS: "AgentController" },
  });

let miniflare: Miniflare | undefined;

const reload: Plugin = {
  name: "reload-miniflare",
  setup: (pluginBuild) => {
    pluginBuild.onEnd(async (buildResult) => {
      if (buildResult.errors.length > 0) return;
      if (miniflare === undefined) {
        miniflare = new Miniflare(optionsOf());
        await miniflare.ready;
        console.log(`sbx's Worker listens on http://localhost:${port}`);
        return;
      }
      await miniflare.setOptions(optionsOf());
      console.log("Reloaded the Worker");
    });
  },
};

const builder = await context({
  entryPoints: [Path.join(directory, "ingress/worker.ts")],
  outfile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "es2024",
  conditions: ["workerd", "worker"],
  external: ["cloudflare:*"],
  loader: { ".sh": "text" },
  logLevel: "warning",
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire("/");',
  },
  plugins: [reload],
});
await builder.watch();

const tick = async () => {
  timer = setTimeout(tick, 60_000 - (Date.now() % 60_000));
  if (miniflare === undefined) return;
  try {
    const worker = await miniflare.getWorker();
    await worker.scheduled({ cron: "* * * * *", scheduledTime: new Date() });
  } catch (error) {
    console.error("The minute's tick failed", error);
  }
};
let timer = setTimeout(tick, 60_000 - (Date.now() % 60_000));

await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
clearTimeout(timer);
await builder.dispose();
await miniflare?.dispose();
