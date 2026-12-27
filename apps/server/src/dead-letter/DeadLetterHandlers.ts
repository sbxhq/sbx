import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { DeadLetter } from "./DeadLetter.ts";

export const DeadLetterHandlers = HttpApiBuilder.group(
  Api,
  "deadLetter",
  Effect.fn(function* (handlers) {
    const deadLetter = yield* DeadLetter;
    return handlers.handleAll({
      list: Effect.fn(function* () {
        const { organizationId } = yield* CurrentUser;
        return yield* deadLetter.list(organizationId);
      }),
      retry: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* deadLetter.requestRetry(organizationId, params.deadLetterId);
      }),
      dismiss: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* deadLetter.dismiss(organizationId, params.deadLetterId);
      }),
    });
  }),
).pipe(Layer.provide(DeadLetter.layer));
