import { PROBE_PROCESS, type RecipePort, type RecipeProcess } from "@sbx/contract";

import { shellQuote } from "../../connection/provider/shell.ts";
import type { SandboxSetup } from "../operationFields.ts";

const CHECK_SECONDS = 5;

/** How long a stopped process may take to exit before its process group is killed. */
const STOP_GRACE_SECONDS = 10;

/** How often a crashed process is started again before process-compose gives up on it. */
const MAX_RESTARTS = 3;

const PROBE_PERIOD_SECONDS = 2;

/**
 * process-compose expands `$` in its config before reading it (`$$` is a `$`), and that expansion
 * also turns `\\` into `\`, which left alone makes a lone backslash an invalid YAML escape. It
 * then renders every string as a Go template, where `{{ "{{" }}` is a literal `{{`.
 */
const literal = (text: string) =>
  text
    .replaceAll("\\", () => "\\\\")
    .replaceAll("$", () => "$$")
    .replaceAll("{{", () => '{{ "{{" }}');

/** One port's check, and what it says when the port fails it. */
const portCheckOf = (processName: string, recipePort: RecipePort) => {
  const { name, port, health } = recipePort;
  if (health === null) {
    return {
      test: `timeout ${CHECK_SECONDS} bash -c ${shellQuote(`: </dev/tcp/localhost/${port}`)}`,
      failure: `${name} (${processName}): nothing accepts connections on port ${port}`,
    };
  }
  const url = `http://localhost:${port}${health}`;
  return {
    test: `curl -fsS --globoff -o /dev/null --max-time ${CHECK_SECONDS} ${shellQuote(url)}`,
    failure: `${name} (${processName}): ${url} didn't answer with a success status`,
  };
};

/**
 * A script that exits 0 once every port of every process answers, and otherwise prints each one that
 * didn't; none when no process lists a port.
 */
export const healthCheckOf = (processes: ReadonlyArray<RecipeProcess>) => {
  const checks = processes.flatMap(({ name, ports }) =>
    ports.map((recipePort) => portCheckOf(name, recipePort)),
  );
  if (checks.length === 0) return null;
  return {
    script: [
      "failed=0",
      ...checks.map(
        ({ test, failure }) =>
          `${test} > /dev/null 2>&1 || { echo ${shellQuote(failure)}; failed=1; }`,
      ),
      'exit "$failed"',
    ].join("\n"),
    timeoutSeconds: CHECK_SECONDS * checks.length + CHECK_SECONDS,
  };
};

/**
 * The process-compose config that runs the recipe in the VM: each process in the checkout, with
 * the recipe's env, started again after a crash; and, when processes list ports, a process that
 * does nothing but is ready once every port answers. JSON, which process-compose reads as YAML.
 */
export const processComposeConfigOf = (sandboxSetup: SandboxSetup) => {
  // On each process, not the project: `project update` replaces a process only when its own
  // config changed, so a changed env must be part of it.
  const environment = Object.entries(sandboxSetup.env).map(
    ([name, value]) => `${name}=${literal(value)}`,
  );
  const processes: Record<string, unknown> = {};
  for (const { name, command } of sandboxSetup.processes) {
    processes[name] = {
      command: literal(command),
      environment,
      working_dir: sandboxSetup.checkout.path,
      availability: { restart: "on_failure", max_restarts: MAX_RESTARTS },
      shutdown: { signal: 15, timeout_seconds: STOP_GRACE_SECONDS },
    };
  }
  const healthCheck = healthCheckOf(sandboxSetup.processes);
  if (healthCheck !== null) {
    processes[PROBE_PROCESS] = {
      command: "sleep infinity",
      readiness_probe: {
        exec: { command: literal(healthCheck.script) },
        period_seconds: PROBE_PERIOD_SECONDS,
        timeout_seconds: healthCheck.timeoutSeconds,
        // Never gives up within the health check's own deadline, which decides.
        failure_threshold: Math.ceil(sandboxSetup.healthTimeoutSeconds / PROBE_PERIOD_SECONDS) + 1,
      },
    };
  }
  return JSON.stringify({
    version: "0.5",
    // A login shell finds the tools mise installed.
    shell: { shell_command: "bash", shell_argument: "-lc" },
    processes,
  });
};
