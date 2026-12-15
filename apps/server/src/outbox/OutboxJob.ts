import type * as Schema from "effect/Schema";

/** A job runs under its own id as its Workflow instance id unless `instanceIdOf` names one. */
export interface OutboxJob<Kind extends string, Payload, Encoded> {
  readonly kind: Kind;
  readonly payload: Schema.Codec<Payload, Encoded>;
  readonly instanceIdOf: (payload: Payload) => string | null;
}

export const OutboxJob = <const Kind extends string, Payload, Encoded>(
  kind: Kind,
  payload: Schema.Codec<Payload, Encoded>,
  options: { readonly instanceIdOf?: (payload: Payload) => string } = {},
): OutboxJob<Kind, Payload, Encoded> => ({
  kind,
  payload,
  instanceIdOf: options.instanceIdOf ?? (() => null),
});

/** Workflows never reuse an instance id, so each retry and attempt needs its own. */
export const retryInstanceIdOf = (instanceId: string, attempt: number) =>
  `${instanceId}-retry-${attempt}`;

export const attemptInstanceIdOf = (instanceId: string, attempt: number) => {
  if (attempt <= 1) return instanceId;
  return `${instanceId}-attempt-${attempt}`;
};

export const runsJobInstance = (runningInstanceId: string, instanceId: string) =>
  runningInstanceId === instanceId || runningInstanceId.startsWith(`${instanceId}-`);
