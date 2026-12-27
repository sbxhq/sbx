import { SANDBOX_HOME, fullNameOf } from "@sbx/contract";
import type * as Redacted from "effect/Redacted";

import { shellQuote } from "../../../connection/provider/shell.ts";
import type { AgentRunner } from "../AgentRunner.ts";

/** Cursor's agent CLI in sbx's base image; the controllers container pins the same one. */
const CURSOR_VERSION = "2026.12.15-99da7c2";
const CURSOR_SHA256 = {
  x64: "af67770ce88e20bd9271acf9f72f2b734aa8a1b4d2d3b557691358ced1c46343",
  arm64: "9a0046ecf1269b3f58e2254ac2329f2694e40c6ecc1829434597f0bf8bf37c3c",
};

/** The pool sbx's controller claims from and registers; its workers join it. */
const CURSOR_POOL = "sbx";

const RUNNER_BASE = "$HOME/.sbx/cursor";
/** A worker idle this long is released and exits, and sbx's idle timer pauses the VM. */
const RELEASE_IDLE_SECONDS = 30 * 60;

/**
 * Cursor's self-hosted pools: a service account's key runs one worker controller, which claims each
 * request queued on sbx's pool, and the session's sandbox runs one worker with the claim's
 * single-use session token.
 */
export const CursorRunner: AgentRunner = {
  name: "Cursor",
  keyLabel: "Service account key",
  keyHelp:
    "In Cursor's dashboard, go to Settings → API Keys → Service Accounts, add a service account that can run Cloud Agents, and copy its key. It's shown once. Pools need Cursor's Enterprise plan.",
  keyUrl: "https://cursor.com/dashboard",
  keyRefusal: () => undefined,
  sessionTypeLabel: "Repositories",
  sessionTypeHelp: `Start a Cloud Agent in Cursor on one of these repositories, on the ${CURSOR_POOL} pool.`,
  keyStep: "Add a service account and copy its key",
  sessionTypeStep: null,
  sessionTypeOf: fullNameOf,
  installCommands: [
    [
      `case "$(uname -m)" in aarch64) platform=arm64 expected=${CURSOR_SHA256.arm64} ;; *) platform=x64 expected=${CURSOR_SHA256.x64} ;; esac`,
      `curl -fsSL -o /tmp/cursor-agent.tgz "https://downloads.cursor.com/lab/${CURSOR_VERSION}/linux/$platform/agent-cli-package.tar.gz"`,
      'echo "$expected  /tmp/cursor-agent.tgz" | sha256sum -c -',
      "rm -rf /opt/cursor-agent && mkdir -p /opt/cursor-agent",
      "tar -xzf /tmp/cursor-agent.tgz -C /opt/cursor-agent --strip-components=1",
      "ln -sfn /opt/cursor-agent/cursor-agent /usr/local/bin/cursor-agent",
      "rm /tmp/cursor-agent.tgz",
    ].join(" && "),
  ],
  // Cursor exports it in each of its agent's shell commands; the worker itself runs without it.
  agentCommandMarker: "CURSOR_CONVERSATION_ID",
  launchOf: ({ token, vendorUrl, runnerId, checkout }) => {
    // The token stays in env and reaches the worker in a file, which the worker reads again on
    // reconnecting.
    const env: Record<string, string | Redacted.Redacted> = { CURSOR_AUTH_TOKEN: token };
    if (runnerId !== null) env.CURSOR_AGENT_WORKER_ID = runnerId;
    if (vendorUrl !== null) env.CURSOR_API_ENDPOINT = vendorUrl;
    // A plain sandbox has no checkout: the agent works in an empty folder and clones what it needs.
    const workerDirectory = checkout?.path ?? `${SANDBOX_HOME}/workspace`;
    return {
      prepare: [
        `mkdir -p "${RUNNER_BASE}" ${shellQuote(workerDirectory)}`,
        `chmod 700 "${RUNNER_BASE}"`,
      ].join("\n"),
      command: [
        `(umask 077 && printf '%s' "$CURSOR_AUTH_TOKEN" > "${RUNNER_BASE}/token")`,
        "unset CURSOR_AUTH_TOKEN",
        [
          "exec cursor-agent worker",
          `--pool ${CURSOR_POOL}`,
          `--auth-token-file "${RUNNER_BASE}/token"`,
          `--worker-dir ${shellQuote(workerDirectory)}`,
          `--idle-release-timeout ${RELEASE_IDLE_SECONDS}`,
          "start",
        ].join(" "),
      ].join("\n"),
      env,
    };
  },
};
