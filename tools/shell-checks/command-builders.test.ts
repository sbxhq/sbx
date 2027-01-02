import * as FileSystem from "node:fs";
import * as OperatingSystem from "node:os";
import * as Path from "node:path";

import { AgentVendorId, RecipeProcess, SANDBOX_HOME, SANDBOX_USER } from "@sbx/contract";
import { agentRunnerOf } from "@sbx/server/agent/runner/agentRunnerOf";
import {
  BASE_IMAGE,
  envProfileCommand,
  ImageStep,
  replayImageSteps,
} from "@sbx/server/connection/provider/image";
import {
  commandArguments,
  commandFile,
  commandScript,
  loginShellCommand,
  runWithOutputInFile,
} from "@sbx/server/connection/provider/shell";
import {
  afterParallelFileCheck,
  checkoutBranchCommandOf,
  checkoutCommitCommandOf,
  fetchUnlessAtCommand,
  refreshStepsOf,
  repositoryStepsOf,
} from "@sbx/server/repository/templateBuild";
import { applicationNoticeHookOf } from "@sbx/server/sandbox/operation/applicationNoticeHookOf";
import { healthCheckOf } from "@sbx/server/sandbox/operation/processComposeConfigOf";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { shellcheckFindings } from "./shellcheck.ts";

/*
 * Shell that sbx builds in TypeScript strings, out of the `.sh` files `shellcheck.test.ts` reads: the
 * base image's steps (agents' installs included), a template's clone and checkout, the steps
 * replayed on a provider without image builds, the health check, agents' runner launches, the
 * hook that tells an agent about the app and the `exec` script. Each is built with values a shell could trip on, where a person's values go in.
 */

/** Quotes, `$`, backquotes, a backslash and every control character a shell reads, in one value. */
const AWKWARD = `it's "a" $HOME \`id\` \\ $(id) ;&|<>`;

/** What runs a script: a Dockerfile's `RUN` runs under `/bin/sh -c`; `exec` runs bash. */
type Dialect = "sh" | "bash";

type BuiltScript = {
  readonly name: string;
  readonly dialect: Dialect;
  readonly script: string;
};

const runCommandsOf = (steps: ReadonlyArray<ImageStep>) =>
  steps.flatMap((imageStep) => {
    if (!ImageStep.guards.Run(imageStep)) return [];
    return [imageStep.command];
  });

/** The commands `replayImageSteps` runs for the steps, each step answering with success. */
const replayedCommandsOf = (steps: ReadonlyArray<ImageStep>) => {
  const commands: Array<string> = [];
  Effect.runSync(
    replayImageSteps(
      steps,
      (command) => {
        commands.push(command);
        return Effect.succeed({ exitCode: 0, outputTail: `${SANDBOX_HOME}/expanded` });
      },
      () => Effect.void,
    ),
  );
  return commands;
};

const templateRepository = { owner: "acme", name: "shop", defaultBranch: `main-${AWKWARD}` };
const gitAuthorization = {
  key: "http.https://github.com/acme/shop.extraheader",
  value: `AUTHORIZATION: basic ${AWKWARD}`,
  credentials: AWKWARD,
};
const recipeFiles = {
  dockerfile: "FROM sbx\nRUN sudo apt-get install -y libvips\n",
  sbxYaml: `prepare: npm ci && echo ${JSON.stringify(AWKWARD)}\n`,
};

const recipeSteps: ReadonlyArray<ImageStep> = [
  ImageStep.cases.Run.make({ command: `apt-get install -y "lib-${AWKWARD}"`, user: "root" }),
  ImageStep.cases.Run.make({
    command: JSON.stringify(["printf", "%s", AWKWARD]),
    user: SANDBOX_USER,
  }),
  ImageStep.cases.Env.make({ name: "TOOLS", value: `$PATH:/opt/${AWKWARD}` }),
  ImageStep.cases.Workdir.make({ path: `${SANDBOX_HOME}/${AWKWARD}/$TOOLS` }),
];

const processes = Schema.decodeSync(Schema.Array(RecipeProcess))([
  {
    name: "web",
    command: "npm run dev",
    ports: [
      { name: "app", port: 3000, health: '/health?q=it\'s"$HOME"`id`$(id);&|<>', preview: true },
      { name: "admin", port: 3001, health: null, preview: false },
    ],
  },
]);

const launchesOf = (agentVendorId: AgentVendorId) =>
  [null, "1.2.3"].flatMap((runnerVersion) =>
    [null, { path: `${SANDBOX_HOME}/${AWKWARD}`, defaultBranch: `main-${AWKWARD}` }].map(
      (checkout) =>
        agentRunnerOf(agentVendorId).launchOf({
          sessionId: `session-${AWKWARD}`,
          token: Redacted.make(AWKWARD),
          vendorUrl: `https://example.com/${AWKWARD}`,
          runnerId: `runner-${AWKWARD}`,
          runnerVersion,
          checkout,
        }),
    ),
  );

const noticeScript = FileSystem.readFileSync(
  new URL("../../apps/server/src/sandbox/operation/scripts/application-notice.sh", import.meta.url),
  "utf8",
);

const execScript = commandScript({
  command: "echo ok",
  cwd: `${SANDBOX_HOME}/${AWKWARD}`,
  env: { PLAIN: AWKWARD, SECRET: Redacted.make(AWKWARD) },
});
const execArguments = commandArguments(execScript, Duration.minutes(1));

const BUILT_SCRIPTS: ReadonlyArray<BuiltScript> = [
  ...[false, true].map((live) => ({
    name: "output-in-file",
    dialect: "bash" as const,
    script: runWithOutputInFile({ run: '"$@"', tailBytes: 100, live }),
  })),
  ...runCommandsOf(BASE_IMAGE.steps).map((script) => ({
    name: "base-image-step",
    dialect: "sh" as const,
    script,
  })),
  ...runCommandsOf(
    repositoryStepsOf(templateRepository, recipeFiles, gitAuthorization, `feature-${AWKWARD}`),
  ).map((script) => ({ name: "template-step", dialect: "sh" as const, script })),
  ...runCommandsOf(
    refreshStepsOf(templateRepository, recipeFiles, "build-1", gitAuthorization),
  ).map((script) => ({ name: "template-refresh-step", dialect: "sh" as const, script })),
  {
    name: "checkout-branch",
    dialect: "sh",
    script: checkoutBranchCommandOf(`feature-${AWKWARD}`, `main-${AWKWARD}`, gitAuthorization),
  },
  {
    name: "fetch-unless-at",
    dialect: "sh",
    script: fetchUnlessAtCommand(
      `commit-${AWKWARD}`,
      checkoutBranchCommandOf(`main-${AWKWARD}`, `main-${AWKWARD}`, gitAuthorization),
    ),
  },
  {
    name: "after-parallel-file-check",
    dialect: "sh",
    script: afterParallelFileCheck(
      checkoutBranchCommandOf(`feature-${AWKWARD}`, `main-${AWKWARD}`, gitAuthorization),
    ),
  },
  {
    name: "checkout-commit",
    dialect: "sh",
    script: checkoutCommitCommandOf(`feature-${AWKWARD}`, `commit-${AWKWARD}`),
  },
  ...replayedCommandsOf([...BASE_IMAGE.steps, ...recipeSteps]).map((script) => ({
    name: "replayed-step",
    dialect: "bash" as const,
    script,
  })),
  { name: "env-profile", dialect: "bash", script: envProfileCommand("TOOLS", `$PATH:${AWKWARD}`) },
  { name: "login-shell", dialect: "sh", script: loginShellCommand(`echo ${AWKWARD}`) },
  { name: "health-check", dialect: "bash", script: healthCheckOf(processes)?.script ?? "" },
  ...AgentVendorId.literals.flatMap((agentVendorId) =>
    launchesOf(agentVendorId).flatMap((launch) => [
      { name: `${agentVendorId}-prepare`, dialect: "bash" as const, script: launch.prepare },
      { name: `${agentVendorId}-command`, dialect: "bash" as const, script: launch.command },
    ]),
  ),
  { name: "application-notice-hook", dialect: "sh", script: applicationNoticeHookOf(noticeScript) },
  { name: "exec-script", dialect: "bash", script: execScript },
  { name: "exec-reader", dialect: "bash", script: execArguments.at(-1) ?? "" },
  {
    name: "exec-file",
    dialect: "bash",
    script: commandFile(execScript, Duration.minutes(1)).command,
  },
];

describe("shell built in TypeScript", () => {
  it("passes ShellCheck", () => {
    const directory = FileSystem.mkdtempSync(Path.join(OperatingSystem.tmpdir(), "built-shell-"));
    try {
      const scripts = BUILT_SCRIPTS.map(({ name, dialect, script }, index) => {
        const path = Path.join(directory, `${String(index).padStart(3, "0")}-${name}.sh`);
        FileSystem.writeFileSync(path, `#!/bin/${dialect}\n${script}\n`);
        return path;
      });
      expect(scripts.length).toBeGreaterThan(40);
      // shellQuote single-quotes a value on purpose, so its `$` and backquotes stay literal.
      expect(shellcheckFindings(scripts, ["SC2016"])).toEqual([]);
    } finally {
      FileSystem.rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("the base image's steps", () => {
  // Debian 12, which Sailboxes replays the steps on, has none of the `t64` names of Ubuntu 24.04,
  // whose packages also answer to the name without it.
  it("install no package by a name only Ubuntu has", () => {
    const ubuntuNames = runCommandsOf(BASE_IMAGE.steps).flatMap(
      (command) => command.match(/\b[a-z0-9][a-z0-9+.-]*t64\b/gu) ?? [],
    );
    expect(ubuntuNames).toEqual([]);
  });
});
