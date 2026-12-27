import type { ReactNode } from "react";
import { Text } from "react-email";

import { light } from "./theme.ts";

/** A paragraph of an email's body, or a quieter one for side notes. */
export function EmailText(props: { readonly children: ReactNode; readonly muted?: boolean }) {
  if (props.muted === true) {
    return (
      <Text
        className="muted"
        style={{ color: light.muted, fontSize: "14px", lineHeight: "22px", margin: "0 0 12px" }}
      >
        {props.children}
      </Text>
    );
  }
  return (
    <Text
      className="text"
      style={{ color: light.text, fontSize: "15px", lineHeight: "24px", margin: "0 0 12px" }}
    >
      {props.children}
    </Text>
  );
}
