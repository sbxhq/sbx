import { PROCESS_LOG_TAIL, SandboxId } from "@sbx/contract";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { Processes } from "./Processes.ts";

/** A recipe's process name; sbx's own probe process, with its underscore, is never one. */
const ProcessName = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u));

const LogQuery = Schema.Struct({
  tail: Schema.optional(
    Schema.NumberFromString.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 5000 })),
  ),
});

/** A process's log, beside the API, since an HttpApi endpoint takes no WebSocket upgrade. */
export const ProcessRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const processes = yield* Processes;
    return HttpRouter.add(
      "GET",
      "/api/sandboxes/:sandboxId/processes/:processName/logs",
      (httpServerRequest: HttpServerRequest.HttpServerRequest) =>
        Effect.all([
          HttpRouter.schemaPathParams(
            Schema.Struct({ sandboxId: SandboxId, processName: ProcessName }),
          ),
          HttpServerRequest.schemaSearchParams(LogQuery),
        ]).pipe(
          Effect.flatMap(([{ sandboxId, processName }, { tail }]) =>
            processes.streamLog(
              httpServerRequest,
              sandboxId,
              processName,
              tail ?? PROCESS_LOG_TAIL,
            ),
          ),
          Effect.catchTag("SchemaError", () =>
            Effect.succeed(
              HttpServerResponse.jsonUnsafe(
                { message: "There is no such sandbox or process" },
                { status: 404 },
              ),
            ),
          ),
        ),
    );
  }),
).pipe(Layer.provide(Processes.layer));
