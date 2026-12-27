import { fullNameOf } from "@sbx/contract";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { shellQuote } from "../../../connection/provider/shell.ts";
import type { AgentRunner } from "../AgentRunner.ts";

/**
 * Claude Code's release in sbx's base image, at least 2.1.328 for `--repository-folder`; the
 * controllers container pins the same one. SHA-256 from the release's manifest.json.
 */
const CLAUDE_VERSION = "2.1.352";
const CLAUDE_SHA256 = {
  x64: "8bc94a846d365351c589c3e249b3c15de0f4fa7b17e32b903ad137d9cfdfa2fa",
  arm64: "c8cb45c2b0d99c8ff8c8d5c82bee3164a367da500de74635afb656278edf8588",
};

/** Where the runner keeps its own state; the session works in sbx's checkout. */
const RUNNER_BASE = "$HOME/.sbx/claude";
/** A session idle this long is released, its runner exits, and sbx's idle timer pauses the VM. */
const RELEASE_IDLE_MINUTES = 30;
/** A backstop for sessions that never count as idle, such as one waiting on a running tool. */
const SESSION_LIMIT_MINUTES = 12 * 60;

/** An environment key is a JWT whose payload names its environment. */
const EnvironmentKeyPayload = Schema.fromJsonString(
  Schema.Struct({ "ccr:pool_id": Schema.String }),
);
const decodeEnvironmentKeyPayload = Schema.decodeUnknownOption(EnvironmentKeyPayload);

const payloadOf = (key: string) => {
  const [, payload] = key.split(".");
  return Result.getOrElse(Base64Url.decodeString(payload ?? ""), () => "");
};

/**
 * Claude Code's self-hosted environments: an environment key runs one orchestrator, and each
 * session queued on the environment gets a sandbox of the repository its person picked, where a
 * runner registers with the session's single-use work order and runs Claude Code.
 */
export const ClaudeRunner: AgentRunner = {
  name: "Claude",
  keyLabel: "Environment key",
  keyHelp:
    "In claude.ai, go to Admin settings → Cloud environments, add a self-hosted environment, and copy its key. It's shown once.",
  keyUrl: "https://claude.ai/admin-settings/cloud-environments",
  keyRefusal: (key) => {
    if (Option.isSome(decodeEnvironmentKeyPayload(payloadOf(Redacted.value(key)))))
      return undefined;
    return "That isn't an environment key.";
  },
  sessionTypeLabel: "Repositories",
  sessionTypeHelp:
    "Start a session in Claude on one of these repositories, in the sbx environment.",
  keyStep: "Add a self-hosted environment and copy its key",
  sessionTypeStep: null,
  sessionTypeOf: fullNameOf,
  installCommands: [
    [
      `case "$(uname -m)" in aarch64) platform=linux-arm64 expected=${CLAUDE_SHA256.arm64} ;; *) platform=linux-x64 expected=${CLAUDE_SHA256.x64} ;; esac`,
      `curl -fsSL -o /tmp/claude "https://downloads.claude.ai/claude-code-releases/${CLAUDE_VERSION}/$platform/claude"`,
      'echo "$expected  /tmp/claude" | sha256sum -c -',
      "install -m 755 /tmp/claude /usr/local/bin/claude",
      "rm /tmp/claude",
    ].join(" && "),
  ],
  // Claude Code sets it in its tools' commands and hooks (2.1.172 and later), not in the runner.
  agentCommandMarker: "CLAUDE_CODE_CHILD_SESSION",
  launchOf: ({ token, checkout }) => {
    const runnerFlags = [
      "exec claude self-hosted-runner",
      "--capacity 1",
      `--base-dir "${RUNNER_BASE}"`,
      `--release-idle-session-min ${RELEASE_IDLE_MINUTES}`,
      `--kill-session-after-min ${SESSION_LIMIT_MINUTES}`,
      "--remove-session-state",
      "--health-port 0",
    ];
    // A plain sandbox has no checkout and no GitHub access of sbx's: the runner clones itself,
    // through Anthropic's git service, with the GitHub the session's person connected on claude.ai.
    if (checkout === null) {
      return {
        prepare: `mkdir -p "${RUNNER_BASE}"`,
        command: [...runnerFlags, "--use-anthropic-git-proxy"].join(" "),
        env: { SELF_HOSTED_RUNNER_ENVIRONMENT_SECRET: token },
      };
    }
    // The runner reuses sbx's checkout as its clone of the session's repository, named as its
    // remote names it, so the agent edits what the app runs.
    return {
      prepare: `mkdir -p "${RUNNER_BASE}"`,
      command: [
        `repository="$(git -C ${shellQuote(checkout.path)} remote get-url origin | sed -E 's#^(https://github\\.com/|git@github\\.com:)##; s#\\.git$##')"`,
        [...runnerFlags, `--repository-folder "$repository"=${shellQuote(checkout.path)}`].join(
          " ",
        ),
      ].join("\n"),
      env: { SELF_HOSTED_RUNNER_ENVIRONMENT_SECRET: token },
    };
  },
};
