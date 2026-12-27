import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import { ProviderError } from "../../connection/provider/ProviderError.ts";
import { WebhookActions, type WebhookOperation } from "../WebhookOperation.ts";
import { WebhookOperationSteps } from "./WebhookOperationSteps.ts";

export const runWebhookOperation = Effect.fn("WebhookOperation")(function* ({
  webhookId,
  operationId,
  action,
}: typeof WebhookOperation.Type) {
  const webhookOperationSteps = yield* WebhookOperationSteps;
  const target = yield* webhookOperationSteps.readWebhookOperation(webhookId, operationId);
  // Removal can supersede a stuck operation or have already deleted the webhook.
  if (Option.isNone(target)) return;
  const targetWebhook = target.value;
  const steps = webhookOperationSteps.stepsFor(targetWebhook, operationId);

  const registerWebhook = Effect.fnUntraced(function* () {
    const ownsWebhook = yield* steps.prepareSigningSecret();
    if (!ownsWebhook) return;
    const registration = yield* steps.registrationOf();
    if (Option.isNone(registration)) {
      return yield* new ProviderError({
        providerId: targetWebhook.providerId,
        operation: "registerWebhook",
        failure: "unsupported",
        retryable: false,
        message: "This provider's client can't register webhooks.",
      });
    }
    const registered = yield* steps.registerProviderWebhook(registration.value).pipe(Effect.result);
    if (Result.isFailure(registered)) {
      return yield* steps.recordRegistrationFailed(registered.failure.message);
    }
    const externalId = registered.success;
    // The new webhook works either way; a leftover is reported on it, and goes when it is removed.
    const removedLeaks = yield* steps
      .removeLeakedProviderWebhooks(registration.value, externalId)
      .pipe(Effect.result);
    let error: string | null = null;
    if (Result.isFailure(removedLeaks)) {
      error = `A webhook an earlier attempt registered is still there: ${removedLeaks.failure.message}`;
    }
    yield* steps.recordRegistered({ externalId, error });
  });

  const removeWebhook = Effect.fnUntraced(function* () {
    const registration = yield* steps.registrationOf();
    if (Option.isSome(registration)) {
      yield* steps.removeProviderWebhook(registration.value);
    }
    yield* steps.recordRemoved();
  });

  switch (action) {
    case WebhookActions.Register:
      return yield* registerWebhook().pipe(
        Effect.catchTag(["ProviderError", "NoConnection"], (error) =>
          steps.recordRegistrationFailed(error.message),
        ),
      );
    case WebhookActions.Remove:
      return yield* removeWebhook().pipe(
        Effect.catchTag(["ProviderError", "NoConnection"], (error) =>
          steps.recordRemovalFailed(error.message),
        ),
      );
  }
});
