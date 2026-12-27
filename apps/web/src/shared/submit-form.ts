import { pending } from "@sbx/ui/runtime/interaction-states";
import type * as React from "react";

type Form = {
  handleSubmit: () => Promise<void>;
  state: { isValid: boolean };
};

const submitOrThrow = async (form: Form) => {
  await form.handleSubmit();
  if (!form.state.isValid) throw new Error("The form has errors");
};

/**
 * Submits a TanStack form with its submit button busy while it works (a `BusyLabel` inside it), so
 * a second press or Enter sends nothing more. A form its validators refuse counts as failed, so the
 * button comes back for the next try. `leavesPage` keeps the spinner until the next page shows, for
 * a form whose next page is its confirmation; `hold` shows a check for a form that stays.
 */
export const submitForm =
  (form: Form, options: { hold?: number; leavesPage?: boolean } = {}) =>
  (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector<HTMLButtonElement>("button[type=submit]");
    if (button === null) {
      void form.handleSubmit();
      return;
    }
    pending(button, () => submitOrThrow(form), {
      error: false,
      hold: options.hold ?? 0,
      leavesPage: options.leavesPage ?? false,
    }).catch(() => undefined);
  };
