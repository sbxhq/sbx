import { redirect } from "@tanstack/react-router";

/**
 * The payment provider adds a customer session token to the checkout's return URL: a key to the
 * billing portal, kept out of the address bar and the browser's history.
 */
const CHECKOUT_SESSION_PARAMETER = "customer_session_token";

/** Redirects to the same page without the checkout's session token, if the URL has one. */
export const dropCheckoutSession = (href: string) => {
  const url = new URL(href, window.location.origin);
  if (!url.searchParams.has(CHECKOUT_SESSION_PARAMETER)) return;
  url.searchParams.delete(CHECKOUT_SESSION_PARAMETER);
  throw redirect({ href: `${url.pathname}${url.search}${url.hash}`, replace: true });
};
