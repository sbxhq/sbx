import { BillingUnavailable } from "@sbx/contract";
import * as Effect from "effect/Effect";

import { leaveFor } from "../shared/leave-for.ts";

/** Far past what a checkout takes to start, so a button never spins on without an answer. */
const STARTS_WITHIN = "20 seconds";

/**
 * Fails a start that gets no answer, so the person can try again. The checkout it may still have
 * made charges nobody: only paying on its page does, and its address never reached them.
 */
export const withStartLimit = <A, E, R>(startCheckout: Effect.Effect<A, E, R>) =>
  Effect.timeoutOrElse(startCheckout, {
    duration: STARTS_WITHIN,
    orElse: () =>
      Effect.fail(new BillingUnavailable({ message: "The payment didn't open. Try again." })),
  });

/** Goes to a checkout on the payment provider's page, in the theme the app shows. */
export const openCheckout = (checkoutUrl: string) => {
  const themedUrl = new URL(checkoutUrl);
  let theme = "light";
  if (document.documentElement.classList.contains("dark")) theme = "dark";
  themedUrl.searchParams.set("theme", theme);
  return leaveFor(themedUrl.href);
};
