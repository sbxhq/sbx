import type * as React from "react";

/**
 * An outcome instead of a form: a `SignedOutIcon`, what happened in a `SignedOutHeading`, and the
 * one way on in `SignedOutActions`.
 */
export function SignedOutMessage(props: { children: React.ReactNode }) {
  return <div className="grid gap-4 text-center">{props.children}</div>;
}
