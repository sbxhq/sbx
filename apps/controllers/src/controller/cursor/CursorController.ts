import { AgentJobOperations, fullNameOf } from "@sbx/contract";
import * as Config from "effect/Config";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Option from "effect/Option";
import { ChildProcess } from "effect/process";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  ControllerSignal,
  DispatchAnswer,
  type DispatchOutput,
  type VendorController,
  type VendorJob,
} from "../VendorController.ts";

/** In the image: the hook that hands each claim to a detached `sbx-dispatch` (apps/controllers/Dockerfile). */
const SPAWN_HOOK = "/usr/local/lib/sbx/cursor-hooks/spawn-worker";
/** The pool sbx's workers join, as `CursorRunner` starts them. */
const POOL = "sbx";
/** The audience of the identity token each claim carries, which names who started the run. */
const IDENTITY_AUDIENCE = "sbx";
const DEFAULT_API_URL = "https://api.cursor.com";

// The controller logs that it watches the pool's queue once its key is accepted; a refused key
// ends it with an error naming the key. Only its own error lines count: detached sbx-dispatch runs
// write to the same output.
const CONNECTED = /^controller: watching /u;
const REFUSED =
  /^Error:\s.*(provided API key is invalid|requires a service-account API key|HTTP 401|requires a service-account key bound to a team)/iu;
/** Cursor takes a claim's failure message of at most this many characters. */
const FAIL_MESSAGE_LIMIT = 500;

/** The claim's identity token: who started the run, for this claim of this worker. */
const IdentityClaims = Schema.fromJsonString(
  Schema.Struct({
    owner_email: Schema.optionalKey(Schema.String),
    nonce: Schema.optionalKey(Schema.String),
    cloud_agent_id: Schema.optionalKey(Schema.String),
    worker_id: Schema.optionalKey(Schema.String),
  }),
);
const decodeIdentityClaims = Schema.decodeUnknownOption(IdentityClaims);

const optionalVariable = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Config.map((value) => Option.getOrNull(Option.filter(value, (text) => text !== ""))),
  );

/**
 * The email of who started the run, from the identity token the controller got with the claim;
 * none unless the token is for this very claim. The token's signature isn't checked here: the
 * controller sets these variables from its claim over TLS, and whoever could set them holds the
 * dispatch key already. A wake carries no token, and is sent as `resumed`.
 */
const requesterEmailOf = (identity: {
  readonly token: string | null;
  readonly nonce: string | null;
  readonly requestId: string;
  readonly workerId: string | null;
}) => {
  if (identity.token === null) return null;
  const [, payload] = identity.token.split(".");
  const claims = decodeIdentityClaims(
    Result.getOrElse(Base64Url.decodeString(payload ?? ""), () => ""),
  );
  if (Option.isNone(claims)) return null;
  const {
    owner_email: ownerEmail,
    nonce,
    cloud_agent_id: agentId,
    worker_id: workerId,
  } = claims.value;
  if (nonce !== identity.nonce || agentId !== identity.requestId) return null;
  if (workerId !== identity.workerId) return null;
  return ownerEmail ?? null;
};

/**
 * Ends the run with sbx's message, which Cursor shows the person; only while a turn waits for the
 * worker, so a run that already has one keeps it. The hook holds the controller's key for this.
 */
const failClaim = Effect.fnUntraced(function* (message: string, vendorJob: VendorJob) {
  const httpClient = yield* HttpClient.HttpClient;
  const failed: DispatchOutput = { stdout: "", stderr: `sbx: ${message}`, exitCode: 1 };
  const apiKey = yield* Config.Redacted("SBX_CURSOR_API_KEY").pipe(
    Config.option,
    Effect.orElseSucceed(Option.none),
  );
  if (Option.isNone(apiKey)) return failed;
  const apiUrl = vendorJob.vendorUrl ?? DEFAULT_API_URL;
  return yield* HttpClientRequest.post(
    `${apiUrl}/v0/private-workers/claims/${encodeURIComponent(vendorJob.sessionId)}/fail`,
  ).pipe(
    HttpClientRequest.basicAuth(Redacted.value(apiKey.value), ""),
    HttpClientRequest.bodyJsonUnsafe({ message: message.slice(0, FAIL_MESSAGE_LIMIT) }),
    httpClient.execute,
    // Within the supervisor's wait for running jobs, after sbx-dispatch's own patience.
    Effect.timeout("10 seconds"),
    Effect.map((response) => {
      if (response.status < 300) return failed;
      return {
        ...failed,
        stderr: `${failed.stderr}\nCursor didn't fail the claim: HTTP ${response.status}.`,
      };
    }),
    Effect.orElseSucceed(() => ({
      ...failed,
      stderr: `${failed.stderr}\nCursor couldn't be reached to fail the claim.`,
    })),
  );
});

/**
 * One `cursor-agent worker controller` per service account key, on sbx's pool. It claims each run
 * queued there and runs the spawn hook with the claim's session token, killing the hook's process
 * group after 60 seconds, which is shorter than a sandbox may take to start; so the hook hands the
 * claim to `sbx-dispatch` in a session of its own and returns. Cursor keeps the claim either way:
 * a worker that doesn't connect fails the run when Cursor stops waiting.
 */
export const CursorController: VendorController = {
  command: (controllerLaunch) =>
    ChildProcess.make(
      "cursor-agent",
      [
        "worker",
        "controller",
        "--spawn",
        SPAWN_HOOK,
        "--pool",
        POOL,
        "--session-token",
        "--identity-audience",
        IDENTITY_AUDIENCE,
      ],
      {
        env: {
          ...controllerLaunch.env,
          HOME: controllerLaunch.home,
          CURSOR_API_KEY: controllerLaunch.key,
          // The controller keeps the key from the hook it runs; the hook needs it to fail a claim.
          SBX_CURSOR_API_KEY: controllerLaunch.key,
          SBX_DISPATCH_PROGRAM: controllerLaunch.dispatchProgram,
          NO_COLOR: "1",
        },
        extendEnv: false,
        cwd: controllerLaunch.home,
        stdin: "ignore",
      },
    ),
  signalOf: (line) => {
    if (REFUSED.test(line)) {
      return ControllerSignal.Refused({ reason: line.replace(/^Error:\s*/u, "") });
    }
    if (CONNECTED.test(line)) return ControllerSignal.Connected();
    return undefined;
  },
  job: Effect.gen(function* () {
    const sessionId = yield* Config.NonEmptyString("CURSOR_REQUEST_ID");
    const workerId = yield* optionalVariable("CURSOR_AGENT_WORKER_ID");
    const owner = yield* optionalVariable("CURSOR_REPO_OWNER");
    const name = yield* optionalVariable("CURSOR_REPO_NAME");
    let sessionType: string | null = null;
    if (owner !== null && name !== null) sessionType = fullNameOf({ owner, name });
    return {
      operation: AgentJobOperations.Spawn,
      sessionId,
      sessionType,
      token: yield* Config.Redacted("CURSOR_AUTH_TOKEN").pipe(
        Config.option,
        Config.map(Option.getOrNull),
      ),
      vendorUrl: yield* optionalVariable("CURSOR_API_URL"),
      branch: null,
      requesterEmail: requesterEmailOf({
        token: yield* optionalVariable("CURSOR_IDENTITY_TOKEN"),
        nonce: yield* optionalVariable("CURSOR_IDENTITY_NONCE"),
        requestId: sessionId,
        workerId,
      }),
      runnerId: workerId,
      runnerVersion: null,
      resumed: (yield* optionalVariable("CURSOR_WAKE")) === "1",
    };
  }),
  answerOf: (dispatchAnswer, vendorJob) =>
    DispatchAnswer.$match(dispatchAnswer, {
      Done: ({ message }) => Effect.succeed({ stdout: message, stderr: "", exitCode: 0 }),
      Refused: ({ message }) => failClaim(message, vendorJob),
      NotYet: ({ message }) => failClaim(message, vendorJob),
      Unreachable: ({ message }) => failClaim(message, vendorJob),
    }),
};
