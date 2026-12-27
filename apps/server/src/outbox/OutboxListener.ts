import * as Context from "effect/Context";

/**
 * Told after a transaction that enqueued a job commits, so the runtime dispatches it at once
 * instead of at the next minute's tick. Each request and each job provides its own.
 */
export const OutboxListener = Context.Reference<{ readonly jobsEnqueued: () => void }>(
  "@sbx/server/outbox/OutboxListener",
  { defaultValue: () => ({ jobsEnqueued: () => undefined }) },
);
