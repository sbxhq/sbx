import { DeviceUserCode, formatUserCode } from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import * as Schema from "effect/Schema";
import type * as React from "react";
import { useId } from "react";

import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { AuthError, errorMessage } from "./auth-client.ts";
import { approveTypedDevice } from "./device-requests.ts";

const CODE_LENGTH = 8;

const lettersOf = (raw: string) =>
  raw
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]/gu, "")
    .slice(0, CODE_LENGTH);

const DeviceCodeValues = Schema.Struct({ code: DeviceUserCode });

// 400: no such code, expired or used; 403: someone else claimed it. Anything else, such as too many
// tries (429), isn't the code's fault, so it says what the server said.
const refusalOf = (error: Error) => {
  if (error instanceof AuthError && (error.status === 400 || error.status === 403)) {
    return "This code doesn't work. Check it, or run sbx login again.";
  }
  return errorMessage(error);
};

/**
 * The code `sbx login` prints, typed or pasted; its one button signs the CLI in as the person.
 * `inline` puts the button beside the field, for a form inside another page.
 */
export function DeviceCodeForm(props: {
  inline?: boolean;
  autoFocus?: boolean;
  onApproved: () => void;
}) {
  const inputId = useId();
  const form = useForm({
    defaultValues: { code: "" },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(DeviceCodeValues),
      onSubmitAsync: async ({ value }) => {
        try {
          await approveTypedDevice(lettersOf(value.code));
          return undefined;
        } catch (error) {
          if (error instanceof Error) return { fields: { code: refusalOf(error) } };
          throw error;
        }
      },
    },
    onSubmit: () => props.onApproved(),
  });
  let look: Pick<React.ComponentProps<typeof FieldInput>, "variant" | "mono" | "className"> = {
    variant: "code",
    className: "h-12 text-center",
  };
  if (props.inline === true) look = { mono: true };
  const input = (
    <form.Field name="code">
      {(field) => (
        <FieldInput
          field={field}
          id={inputId}
          autoFocus={props.autoFocus}
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="XXXX-XXXX"
          {...look}
          onChange={(event) => field.handleChange(formatUserCode(lettersOf(event.target.value)))}
        />
      )}
    </form.Field>
  );
  if (props.inline === true) {
    return (
      <form noValidate className="flex items-start gap-2" onSubmit={submitForm(form)}>
        <Field className="min-w-0 wrap-anywhere">
          <FieldLabel htmlFor={inputId} className="sr-only">
            Code
          </FieldLabel>
          {input}
        </Field>
        <Button type="submit" variant="outline">
          <BusyLabel>Sign in</BusyLabel>
        </Button>
      </form>
    );
  }
  return (
    <form noValidate className="grid gap-6" onSubmit={submitForm(form)}>
      <Field>
        <FieldLabel htmlFor={inputId}>Code</FieldLabel>
        {input}
      </Field>
      <Button type="submit" className="w-full">
        <BusyLabel>Sign in the CLI</BusyLabel>
      </Button>
    </form>
  );
}
