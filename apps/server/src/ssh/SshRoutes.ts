import { SandboxId } from "@sbx/contract";
import * as Effect from "effect/Effect";
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { SshRelay } from "./SshRelay.ts";

/** Beside the API, since an HttpApi endpoint takes no WebSocket upgrade. */
export const SshRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const sshRelay = yield* SshRelay;
    return HttpRouter.add(
      "GET",
      "/api/sandboxes/:sandboxId/ssh",
      (httpServerRequest: HttpServerRequest.HttpServerRequest) =>
        HttpRouter.schemaPathParams(Schema.Struct({ sandboxId: SandboxId })).pipe(
          Effect.flatMap(({ sandboxId }) => sshRelay.connect(httpServerRequest, sandboxId)),
          Effect.catchTag("SchemaError", () =>
            Effect.succeed(
              HttpServerResponse.jsonUnsafe(
                { message: "There is no such sandbox" },
                { status: 404 },
              ),
            ),
          ),
        ),
    );
  }),
).pipe(Layer.provide(SshRelay.layer));
