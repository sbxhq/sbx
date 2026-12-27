import { SANDBOX_HOME } from "@sbx/contract";
import type * as Redacted from "effect/Redacted";

import { shellQuote } from "../../../connection/provider/shell.ts";
import type { AgentRunner } from "../AgentRunner.ts";

/**
 * The `devin-remote` release in sbx's base image, used when a session pins none; SHA-256 from the
 * `.sha256` file published next to each binary.
 */
const DEVIN_REMOTE_VERSION = "922d657594";
const DEVIN_REMOTE_SHA256 = {
  x64: "989f1eecc9899a0cc40ee637de8f0a79a845bb41e71ed1e8e06c643271b3bbd2",
  arm64: "1ed6a00a19d1dadd059d4ea10bf652108ac755903a0233275a101e0aa052e3bd",
};
const DEVIN_REMOTE_BASE_URL = "https://static.devin.ai/devin-rs/remote";

const RUNNER_BASE = `${SANDBOX_HOME}/.sbx/devin`;

/** A release Devin names is a short git SHA; anything else falls back to the installed one. */
const releaseOf = (runnerVersion: string | null) => {
  if (runnerVersion === null || runnerVersion === DEVIN_REMOTE_VERSION) return null;
  if (!/^[0-9a-f]{7,40}$/u.test(runnerVersion)) return null;
  return runnerVersion;
};

/**
 * Devin's outposts: a service user's token runs sbx's own controller, which claims each session
 * queued on the account's outposts, and the session's sandbox runs `devin-remote serve` with the
 * claim's connect token. The agent loop stays in Devin's cloud; the sandbox runs its commands.
 */
export const DevinRunner: AgentRunner = {
  name: "Devin",
  keyLabel: "Service user token",
  keyHelp:
    "In Devin, open Settings → Devin API → Service users, add a service user whose role has Outposts write, and copy its token. It's shown once.",
  keyUrl: "https://app.devin.ai/settings",
  keyRefusal: () => undefined,
  sessionTypeLabel: "Outposts",
  sessionTypeHelp:
    "In Devin, add a Linux outpost with each of these names under Settings → Environment → Outposts. A session on one gets a sandbox of that repository.",
  keyStep: "Add a service user with Outposts write and copy its token",
  sessionTypeStep: "Add a Linux outpost with each of these names",
  sessionTypeOf: ({ owner, name }) => `${owner}-${name}`,
  installCommands: [
    [
      `case "$(uname -m)" in aarch64) platform=linux_arm64 expected=${DEVIN_REMOTE_SHA256.arm64} ;; *) platform=linux_x64 expected=${DEVIN_REMOTE_SHA256.x64} ;; esac`,
      `curl -fsSL -o /tmp/devin-remote "${DEVIN_REMOTE_BASE_URL}/devin-remote_${DEVIN_REMOTE_VERSION}_$platform"`,
      'echo "$expected  /tmp/devin-remote" | sha256sum -c -',
      "install -m 755 /tmp/devin-remote /usr/local/bin/devin-remote",
      "rm /tmp/devin-remote",
    ].join(" && "),
  ],
  // devin-remote serves its tools to the agent's commands on this port; its own shells don't have it.
  agentCommandMarker: "DEVIN_TOOLS_PORT",
  launchOf: ({ sessionId, token, vendorUrl, runnerVersion, checkout }) => {
    // Devin's id names a folder, so nothing in it may lead out of the sessions folder.
    const sessionDirectory = `${RUNNER_BASE}/sessions/${sessionId.replace(/[^\w-]/gu, "_")}`;
    const env: Record<string, string | Redacted.Redacted> = {
      DEVIN_OUTPOST_CONNECT_TOKEN: token,
      DEVIN_OUTPOST_SESSION_ID: sessionId,
      DEVIN_REMOTE_STATE_DIR: `${sessionDirectory}/state`,
    };
    if (vendorUrl !== null) env.DEVIN_OUTPOST_GATEWAY_URL = vendorUrl;
    const prepare = [
      `mkdir -p ${shellQuote(`${sessionDirectory}/state`)} ${shellQuote(`${sessionDirectory}/repos`)}`,
    ];
    // Devin works in `repos/<name>` of the folder it starts in, and clones what isn't there.
    if (checkout !== null) {
      prepare.push(
        `ln -sfn ${shellQuote(checkout.path)} ${shellQuote(`${sessionDirectory}/repos`)}/"$(basename ${shellQuote(checkout.path)})"`,
      );
    }
    // A session pinned to another release gets it next to the installed one, checked against the
    // checksum Devin publishes with it.
    const release = releaseOf(runnerVersion);
    let binary = "devin-remote";
    if (release !== null) {
      binary = shellQuote(`${RUNNER_BASE}/bin/devin-remote_${release}`);
      const download = shellQuote(`${RUNNER_BASE}/bin/devin-remote_${release}.download`);
      prepare.push(
        [
          `if [ ! -x ${binary} ]; then`,
          `case "$(uname -m)" in aarch64) platform=linux_arm64 ;; *) platform=linux_x64 ;; esac`,
          `&& mkdir -p ${shellQuote(`${RUNNER_BASE}/bin`)}`,
          `&& curl -fsSL -o ${download} "${DEVIN_REMOTE_BASE_URL}/devin-remote_${release}_$platform"`,
          `&& echo "$(curl -fsSL "${DEVIN_REMOTE_BASE_URL}/devin-remote_${release}_$platform.sha256" | cut -d' ' -f1)  "${download} | sha256sum -c -`,
          `&& chmod 755 ${download} && mv ${download} ${binary}; fi`,
        ].join(" "),
      );
    }
    // A sandbox from a template built before devin-remote joined the base image has none: it gets
    // the installed release, checked against the checksum pinned here.
    if (release === null) {
      const installed = `${RUNNER_BASE}/bin/devin-remote_${DEVIN_REMOTE_VERSION}`;
      const download = shellQuote(`${installed}.download`);
      prepare.push(
        [
          `if ! command -v devin-remote >/dev/null && [ ! -x ${shellQuote(installed)} ]; then`,
          `case "$(uname -m)" in aarch64) platform=linux_arm64 expected=${DEVIN_REMOTE_SHA256.arm64} ;; *) platform=linux_x64 expected=${DEVIN_REMOTE_SHA256.x64} ;; esac`,
          `&& mkdir -p ${shellQuote(`${RUNNER_BASE}/bin`)}`,
          `&& curl -fsSL -o ${download} "${DEVIN_REMOTE_BASE_URL}/devin-remote_${DEVIN_REMOTE_VERSION}_$platform"`,
          `&& echo "$expected  "${download} | sha256sum -c -`,
          `&& chmod 755 ${download} && mv ${download} ${shellQuote(installed)}; fi`,
        ].join(" "),
      );
      binary = `"$(command -v devin-remote || echo ${shellQuote(installed)})"`;
    }
    return {
      prepare: prepare.join("\n"),
      command: `cd ${shellQuote(sessionDirectory)} && exec ${binary} serve`,
      env,
    };
  },
};
