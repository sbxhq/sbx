import * as React from "react";
import { CheckIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@sbx/ui/components/button";
import { pending, type PendingOptions } from "@sbx/ui/runtime/interaction-states";

/** How long `done` replaces the label, as long as the runtime holds its check. */
const DONE_HOLD = 1100;

/**
 * A button whose work takes a moment: its label stays in place while a spinner shows over it
 * (only after 100 ms, then for at least 500 ms), and clicks while it works are swallowed. With
 * `done` or `hold` a check confirms it; with `leavesPage` the spinner stays, since the page is
 * going away. `onAction` rejects to say it failed: `onError` says why where the person looks, a
 * toast with the error's message unless the caller passes its own.
 */
function BusyButton({
  onAction,
  onError,
  hold,
  leavesPage = false,
  done,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "onClick" | "onError"> & {
  onAction: () => Promise<void>;
  /** Shows a failure; a toast with its message by default. */
  onError?: (error: Error) => void;
  /** How long the check stays after the work, in milliseconds: none, or a moment with `done`. */
  hold?: number;
  /** The work takes the person to another page, so the button stays busy until it goes. */
  leavesPage?: boolean;
  /** A word that replaces the label for a moment when the work is too quick for a spinner. */
  done?: string;
}) {
  const options: PendingOptions = { error: false, hold: 0 };
  if (done !== undefined) {
    options.say = { success: done };
    options.hold = DONE_HOLD;
  }
  if (hold !== undefined) options.hold = hold;
  if (leavesPage) options.leavesPage = true;
  const showError = onError ?? ((error: Error) => toast.error(error.message));
  return (
    <Button
      {...props}
      onClick={(event) => {
        pending(event.currentTarget, onAction, options).catch(showError);
      }}
    >
      <BusyLabel done={done}>{children}</BusyLabel>
    </Button>
  );
}

/** The parts the runtime animates: the label, an optional done label in the same cell, the icon. */
function BusyLabel({ done, children }: { done?: string | undefined; children: React.ReactNode }) {
  if (done === undefined) {
    return (
      <>
        <span className="ix-label">{children}</span>
        <span className="ix-icon" aria-hidden="true" />
      </>
    );
  }
  return (
    <>
      <span className="ix-swap">
        <span className="ix-label">{children}</span>
        <span className="ix-done" aria-hidden="true">
          <CheckIcon aria-hidden="true" />
          {done}
        </span>
      </span>
      <span className="ix-icon" aria-hidden="true" />
    </>
  );
}

export { BusyButton, BusyLabel };
