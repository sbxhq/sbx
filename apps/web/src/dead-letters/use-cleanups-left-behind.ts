import { DeadLetterTarget } from "@sbx/contract";

import { useSandboxes } from "../sandboxes/use-sandboxes.ts";
import { useDeadLetters } from "./use-dead-letters.ts";

/**
 * A provider's or a service's cleanups whose sandbox is gone, so they have no sandbox page to show
 * on. Jobs about no sandbox at all are an operator's: they show nowhere yet.
 */
export const useCleanupsLeftBehind = (targetTag: DeadLetterTarget["_tag"]) => {
  const deadLetters = useDeadLetters();
  const sandboxes = useSandboxes();
  // TODO: show jobs that gave up and belong to no sandbox, provider or service (an operator's view).
  if (sandboxes.data === undefined) return [];
  return (deadLetters.data ?? []).filter(
    (deadLetter) =>
      DeadLetterTarget.isAnyOf([targetTag])(deadLetter.target) &&
      !sandboxes.data.some((sandbox) => sandbox.id === deadLetter.sandboxId),
  );
};
