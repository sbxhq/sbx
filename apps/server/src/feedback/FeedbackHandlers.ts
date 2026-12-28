import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Feedback } from "./Feedback.ts";

export const FeedbackHandlers = HttpApiBuilder.group(
  Api,
  "feedback",
  Effect.fn(function* (handlers) {
    const feedback = yield* Feedback;
    return handlers.handleAll({
      sendFeedback: Effect.fn(function* ({ payload }) {
        yield* feedback.sendFeedback(yield* CurrentUser, payload);
      }),
      sendSandboxFeedback: Effect.fn(function* ({ headers, payload }) {
        yield* feedback.sendSandboxFeedback(headers.authorization, payload);
      }),
    });
  }),
).pipe(Layer.provide(Feedback.layer));
