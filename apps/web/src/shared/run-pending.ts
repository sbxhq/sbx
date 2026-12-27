import { pending } from "@sbx/ui/runtime/interaction-states";
import type * as React from "react";

/**
 * A form's submit: its submit button busy while `work` runs, a second press swallowed, and the
 * failure's message handed to `onFailure`, to show where the person looks.
 */
export const runPending =
  (work: () => Promise<unknown>, onFailure: (error: Error) => void) =>
  (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector<HTMLButtonElement>("button[type=submit]");
    if (button === null) return;
    pending(button, work, { error: false, hold: 0 }).catch(onFailure);
  };
