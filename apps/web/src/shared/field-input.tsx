import { FieldError } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import type { AnyFieldApi } from "@tanstack/react-form";
import type * as React from "react";

import { IGNORED_BY_PASSWORD_MANAGERS } from "./password-managers.ts";

/** Password managers fill only an input that names what it holds, as sign-in and sign-up do. */
export function FieldInput({
  field,
  ...props
}: { field: AnyFieldApi } & React.ComponentProps<typeof Input>) {
  let passwordManagers = {};
  if (props.autoComplete === undefined || props.autoComplete === "off") {
    passwordManagers = IGNORED_BY_PASSWORD_MANAGERS;
  }
  return (
    <>
      <Input
        id={field.name}
        name={field.name}
        value={field.state.value}
        onBlur={field.handleBlur}
        onChange={(event) => field.handleChange(event.target.value)}
        aria-invalid={!field.state.meta.isValid}
        {...passwordManagers}
        {...props}
      />
      <FieldError errors={field.state.meta.errors} />
    </>
  );
}
