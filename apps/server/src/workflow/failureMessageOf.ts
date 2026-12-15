import * as Cause from "effect/Cause";
import * as Predicate from "effect/Predicate";

/** Drizzle appends a query's parameters, which can hold a person's data; they stay out. */
const withoutParameters = (message: string) =>
  message
    .split("\n")
    .filter((line) => !line.startsWith("params:"))
    .join("\n");

/**
 * Every message along a failure's chain of causes, outermost first: Drizzle's query error says
 * which query failed and its cause what Postgres answered, while a step's own wrapper says nothing.
 */
export const failureMessageOf = <E>(cause: Cause.Cause<E>) => {
  const messages: Array<string> = [];
  let failure = Cause.squash(cause);
  while (Predicate.isError(failure)) {
    const message = withoutParameters(failure.message).trim();
    if (message !== "" && !messages.includes(message)) messages.push(message);
    failure = failure.cause;
  }
  if (messages.length === 0) return Cause.pretty(cause);
  return messages.join(": ");
};
