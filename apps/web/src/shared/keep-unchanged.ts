import type { QueryObserverOptions } from "@tanstack/react-query";
import * as Equal from "effect/Equal";

/**
 * A query's `structuralSharing` that keeps what didn't change even when it holds a Date, which
 * TanStack's default never keeps: in a list of entries with an `id`, each entry equal to the
 * previous one with its `id` stays that object, and the previous list when every entry did, so a
 * poll that changed nothing renders nothing again and one that changed a row renders that row.
 */
export const keepUnchanged: Exclude<
  QueryObserverOptions["structuralSharing"],
  boolean | undefined
> = (previous, next) => {
  if (previous === undefined) return next;
  if (!Array.isArray(previous) || !Array.isArray(next)) {
    if (Equal.equals(previous, next)) return previous;
    return next;
  }
  const previousById = new Map(previous.map((entry) => [entry.id, entry]));
  let changed = previous.length !== next.length;
  const sharedEntries = next.map((entry, index) => {
    const previousEntry = previousById.get(entry.id);
    if (previousEntry === undefined || !Equal.equals(previousEntry, entry)) {
      changed = true;
      return entry;
    }
    if (previous[index] !== previousEntry) changed = true;
    return previousEntry;
  });
  if (!changed) return previous;
  return sharedEntries;
};
