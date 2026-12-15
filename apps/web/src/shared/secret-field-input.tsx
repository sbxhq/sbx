import { FieldError } from "@sbx/ui/components/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@sbx/ui/components/input-group";
import type { AnyFieldApi } from "@tanstack/react-form";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";

import { IGNORED_BY_PASSWORD_MANAGERS } from "./password-managers.ts";

/** A key or secret input, hidden until revealed. */
export function SecretFieldInput({
  field,
  ...props
}: { field: AnyFieldApi } & Omit<React.ComponentProps<typeof InputGroupInput>, "type">) {
  const [revealed, setRevealed] = useState(false);
  let inputType = "password";
  if (revealed) inputType = "text";
  let toggleLabel = "Show";
  if (revealed) toggleLabel = "Hide";
  return (
    <>
      <InputGroup>
        <InputGroupInput
          id={field.name}
          name={field.name}
          type={inputType}
          value={field.state.value}
          onBlur={field.handleBlur}
          onChange={(event) => field.handleChange(event.target.value)}
          aria-invalid={!field.state.meta.isValid}
          spellCheck={false}
          {...IGNORED_BY_PASSWORD_MANAGERS}
          {...props}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label={toggleLabel}
            aria-pressed={revealed}
            onClick={() => setRevealed(!revealed)}
          >
            {revealed && <EyeOffIcon />}
            {!revealed && <EyeIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <FieldError errors={field.state.meta.errors} />
    </>
  );
}
