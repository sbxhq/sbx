// oxlint-disable sbx/file-named-after-export -- also a command (`bun scripts/configuration.ts dev -- …`), named for what it sets up

import * as Schema from "effect/Schema";
import * as ChildProcess from "node:child_process";
import * as FileSystem from "node:fs";

import { root, SERVER_ENVIRONMENT } from "./environment-file.ts";

const ExportedVariables = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String })),
);

const ProjectFile = Schema.fromJsonString(Schema.Struct({ workspaceId: Schema.String }));

const reasonOf = (exported: ChildProcess.SpawnSyncReturns<string>) => {
  if (exported.error !== undefined) return "the infisical CLI isn't installed";
  return exported.stderr.trim().split("\n").at(-1) ?? `infisical exited with ${exported.status}`;
};

/**
 * One environment of sbx's project in Infisical (`.infisical.json` names the project
 * and the instance), read with Infisical's CLI as whoever is logged in to it, or `INFISICAL_TOKEN`.
 * Empty, with the reason printed, when the CLI or the login is missing, so a checkout without
 * access to the project runs on `apps/server/.env` alone.
 */
export const readConfiguration = (environment: string): Map<string, string> => {
  const variables = new Map<string, string>();
  if (!FileSystem.existsSync(root(".infisical.json"))) return variables;
  // The CLI reads the project from the file only for a person; a machine identity's token needs it passed.
  const { workspaceId } = Schema.decodeSync(ProjectFile)(
    FileSystem.readFileSync(root(".infisical.json"), "utf8"),
  );
  const exported = ChildProcess.spawnSync(
    "infisical",
    ["export", `--env=${environment}`, `--projectId=${workspaceId}`, "--format=json", "--silent"],
    { cwd: root("."), encoding: "utf8" },
  );
  if (exported.error !== undefined || exported.status !== 0) {
    console.warn(
      `Not reading Infisical's ${environment} variables (${reasonOf(exported)}); ` +
        `using ${SERVER_ENVIRONMENT} alone. \`infisical login\` reads them.`,
    );
    return variables;
  }
  for (const { key, value } of Schema.decodeSync(ExportedVariables)(exported.stdout)) {
    variables.set(key, value);
  }
  console.log(`read ${variables.size} variables from Infisical's ${environment} environment`);
  return variables;
};

/**
 * `bun scripts/configuration.ts <environment> -- <command…>` runs the command with that
 * environment's variables. The shell's win over the project's, and the project's over
 * `apps/server/.env`, which only fills in what both leave unset.
 */
if (import.meta.main) {
  const [environment, separator, command, ...commandArguments] = process.argv.slice(2);
  if (environment === undefined || separator !== "--" || command === undefined) {
    console.error("Usage: bun scripts/configuration.ts <environment> -- <command…>");
    process.exit(2);
  }
  const child = ChildProcess.spawn(command, commandArguments, {
    stdio: "inherit",
    env: { ...Object.fromEntries(readConfiguration(environment)), ...process.env },
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("exit", (code) => process.exit(code ?? 1));
}
