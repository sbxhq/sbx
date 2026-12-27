import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { Authentication } from "../account/AccountApi.ts";
import { SandboxId } from "../ids.ts";
import { SandboxNotFound } from "../sandbox/errors.ts";
import { ProcessesNotYours, ProcessesUnavailable } from "./errors.ts";

/** One of the recipe's processes, as process-compose runs it in the VM. */
export const SandboxProcess = Schema.Struct({
  name: Schema.String,
  /** process-compose's: `Running`, `Pending`, `Restarting`, `Completed`, `Error` and the like. */
  status: Schema.String,
  restarts: Schema.Int,
  /** Its last exit's code; 0 while it never exited. */
  exitCode: Schema.Int,
  /** When it last started; none while it never did. */
  startedAt: Schema.NullOr(Schema.Date),
});
export type SandboxProcess = typeof SandboxProcess.Type;

/**
 * One line of a process's log, as the log's WebSocket sends it:
 * `GET /api/sandboxes/:sandboxId/processes/:name/logs?tail=<lines>` (beside the API, since an
 * HttpApi endpoint takes no WebSocket upgrade), the last lines first, then each new one.
 */
export const ProcessLogMessage = Schema.Struct({
  message: Schema.String,
  process_name: Schema.String,
});
export type ProcessLogMessage = typeof ProcessLogMessage.Type;

/** How many of a log's last lines its WebSocket sends first, unless it asks for others. */
export const PROCESS_LOG_TAIL = 200;

export class ProcessApi extends HttpApiGroup.make("process")
  .add(
    HttpApiEndpoint.get("list", "/:sandboxId/processes", {
      params: { sandboxId: SandboxId },
      success: Schema.Array(SandboxProcess),
      error: [SandboxNotFound, ProcessesNotYours, ProcessesUnavailable],
    }),
  )
  .middleware(Authentication)
  .prefix("/api/sandboxes") {}
