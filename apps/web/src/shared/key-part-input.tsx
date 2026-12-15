import type { AnyFieldApi } from "@tanstack/react-form";

import { FieldInput } from "./field-input.tsx";
import { SecretFieldInput } from "./secret-field-input.tsx";

/** One part of a pasted key: its secret masked until revealed, an id part shown as it is. */
export function KeyPartInput(props: {
  readonly field: AnyFieldApi;
  readonly secret: boolean;
  readonly placeholder: string | undefined;
  readonly invalid: boolean;
  readonly describedBy?: string | undefined;
}) {
  if (props.secret) {
    return (
      <SecretFieldInput
        field={props.field}
        placeholder={props.placeholder}
        aria-invalid={props.invalid}
        aria-describedby={props.describedBy}
      />
    );
  }
  return (
    <FieldInput
      field={props.field}
      spellCheck={false}
      placeholder={props.placeholder}
      aria-invalid={props.invalid}
      aria-describedby={props.describedBy}
    />
  );
}
