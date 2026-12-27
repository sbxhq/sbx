import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Processes } from "./Processes.ts";

export const ProcessHandlers = HttpApiBuilder.group(
  Api,
  "process",
  Effect.fn(function* (handlers) {
    const processes = yield* Processes;
    return handlers.handleAll({
      list: Effect.fn(function* ({ params }) {
        const { userId, organizationId } = yield* CurrentUser;
        return yield* processes.list(params.sandboxId, organizationId, userId);
      }),
    });
  }),
).pipe(Layer.provide(Processes.layer));
