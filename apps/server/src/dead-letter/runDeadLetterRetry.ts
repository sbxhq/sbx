import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Connection } from "../connection/Connection.ts";
import { asStep } from "../workflow/steps.ts";
import { DeadLetter } from "./DeadLetter.ts";
import type { DeadLetterRetry } from "./DeadLetterRetry.ts";

export const runDeadLetterRetry = Effect.fn("DeadLetterRetry")(function* ({
  deadLetterId,
}: typeof DeadLetterRetry.Type) {
  const deadLetter = yield* DeadLetter;
  const connection = yield* Connection;
  yield* Effect.gen(function* () {
    const parkedProviderSandbox = yield* deadLetter.readParkedProviderSandbox(deadLetterId);
    if (Option.isNone(parkedProviderSandbox)) return;
    const { connectionId, externalId, attempts } = parkedProviderSandbox.value;
    const failure = yield* connection.clientFor(connectionId).pipe(
      Effect.flatMap((providerClient) => providerClient.destroy(externalId)),
      Effect.match({
        onSuccess: () => Option.none<string>(),
        onFailure: ({ message }) => Option.some(message),
      }),
    );
    yield* deadLetter.recordAttempt(deadLetterId, attempts, failure);
  }).pipe(asStep("RetryDeadLetter", Schema.Void));
});
