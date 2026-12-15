import { ServiceId } from "@sbx/contract";
import type * as Context from "effect/Context";
import * as Schema from "effect/Schema";

import { CallFailure, type CallGuards, externalCalls } from "../../external/calls.ts";

/** A call to a service that failed. `retryable` says whether trying again can help. */
export class ServiceError extends Schema.TaggedError<ServiceError>()("ServiceError", {
  serviceId: ServiceId,
  operation: Schema.String,
  failure: CallFailure,
  retryable: Schema.Boolean,
  message: Schema.String,
  /** The account setting the service refused, when the refusal is about one. */
  setting: Schema.optional(Schema.String),
  /** With `circuit-open`: how long until the service is tried again. */
  retryAfterMilliseconds: Schema.optional(Schema.Finite),
}) {
  /** Refused by the service, or by sbx before calling it: trying again doesn't help. */
  static refused(serviceId: ServiceId, operation: string, message: string, setting?: string) {
    return new ServiceError({
      serviceId,
      operation,
      failure: "rejected",
      retryable: false,
      message,
      setting,
    });
  }
}

export const serviceCalls = <R>(
  serviceId: ServiceId,
  context: Context.Context<R>,
  callGuards: CallGuards,
) =>
  externalCalls({
    name: serviceId,
    context,
    callGuards,
    failWith: (details) => new ServiceError({ serviceId, ...details }),
    isOwnError: Schema.is(ServiceError),
  });
