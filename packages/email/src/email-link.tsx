import type { ReactNode } from "react";
import { Link } from "react-email";

import { light } from "./theme.ts";

/** A link inside a paragraph. */
export function EmailLink(props: { readonly href: string; readonly children: ReactNode }) {
  return (
    <Link
      className="text"
      href={props.href}
      style={{ color: light.text, textDecoration: "underline" }}
    >
      {props.children}
    </Link>
  );
}
