import { ProviderId } from "@sbx/contract";
import type * as Context from "effect/Context";
import * as Schema from "effect/Schema";

import { CallFailure, type CallGuards, externalCalls } from "../../external/calls.ts";

/** A call to a provider that failed. `retryable` says whether trying again can help. */
export class ProviderError extends Schema.TaggedError<ProviderError>()("ProviderError", {
  providerId: ProviderId,
  operation: Schema.String,
  failure: CallFailure,
  retryable: Schema.Boolean,
  message: Schema.String,
  /** The connection setting the provider refused, when the refusal is about one. */
  setting: Schema.optional(Schema.String),
  /** With `circuit-open`: how long until the provider is tried again. */
  retryAfterMilliseconds: Schema.optional(Schema.Finite),
}) {}

export const providerCalls = <R>(
  providerId: ProviderId,
  context: Context.Context<R>,
  callGuards: CallGuards,
) =>
  externalCalls({
    name: providerId,
    context,
    callGuards,
    failWith: (details) => new ProviderError({ providerId, ...details }),
    isOwnError: Schema.is(ProviderError),
  });
