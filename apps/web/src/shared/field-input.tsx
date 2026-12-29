import { FieldDescription, FieldError } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import type { AnyFieldApi } from "@tanstack/react-form";
import type * as React from "react";

import { IGNORED_BY_PASSWORD_MANAGERS } from "./ignored-by-password-managers.ts";

const messageOf = (error: string | { message?: string } | undefined) => {
  if (typeof error === "string") return error;
  return error?.message;
};

/**
 * A form field's input and the line under it: the hint, or the error in the hint's place. A field
 * without a hint keeps no empty line; its error appears only after the person submits, so the form
 * moves only in answer to them. Password managers fill only a field whose `autoComplete` names what
 * it holds.
 */
export function FieldInput({
  field,
  hint,
  ...props
}: { field: AnyFieldApi; hint?: string } & React.ComponentProps<typeof Input>) {
  let passwordManagers = {};
  if (props.autoComplete === undefined || props.autoComplete === "off") {
    passwordManagers = IGNORED_BY_PASSWORD_MANAGERS;
  }
  const lineId = `${props.id ?? field.name}-line`;
  const invalid = !field.state.meta.isValid;
  let describedBy: string | undefined;
  if (invalid || hint !== undefined) describedBy = lineId;
  return (
    <>
      <Input
        id={field.name}
        name={field.name}
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.value)}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        {...passwordManagers}
        {...props}
      />
      {invalid && <FieldError id={lineId}>{messageOf(field.state.meta.errors[0])}</FieldError>}
      {!invalid && hint !== undefined && (
        <FieldDescription id={lineId} className="min-h-5">
          {hint}
        </FieldDescription>
      )}
    </>
  );
}
