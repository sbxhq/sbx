import { NewPassword } from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { CircleCheckIcon, LinkIcon } from "lucide-react";
import { useState } from "react";

import { FieldInput } from "../shared/field-input.tsx";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { AuthError, authCall, authClient, errorMessage } from "./auth-client.ts";

const ResetPasswordValues = Schema.Struct({ newPassword: NewPassword });

/** Better Auth sends a used or expired link here without its token, or refuses the token later. */
export function ResetPasswordForm(props: { token: string | undefined }) {
  const [state, setState] = useState<"form" | "done" | "expired">("form");
  const form = useForm({
    defaultValues: { newPassword: "" },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(ResetPasswordValues),
      onSubmitAsync: async ({ value }) => {
        try {
          await authCall(
            authClient.resetPassword({ newPassword: value.newPassword, token: props.token }),
          );
          return undefined;
        } catch (error) {
          if (error instanceof AuthError && error.code === "INVALID_TOKEN") {
            setState("expired");
            return { form: error.code };
          }
          if (error instanceof Error) return { fields: { newPassword: errorMessage(error) } };
          throw error;
        }
      },
    },
    onSubmit: () => setState("done"),
  });
  if (props.token === undefined || state === "expired") {
    return (
      <div className="grid gap-4 text-center">
        <LinkIcon aria-hidden="true" className="mx-auto size-6 text-muted-foreground" />
        <SignedOutHeading title="This link has expired">
          A link works once, for an hour.
        </SignedOutHeading>
        <Button nativeButton={false} render={<Link to="/forgot-password" />}>
          Send a new link
        </Button>
      </div>
    );
  }
  if (state === "done") {
    return (
      <div className="grid gap-4 text-center">
        <CircleCheckIcon aria-hidden="true" className="mx-auto size-6 text-foreground" />
        <SignedOutHeading title="Your password is set" />
        <Button nativeButton={false} render={<Link to="/sign-in" />}>
          Sign in
        </Button>
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      <SignedOutHeading title="Set a new password" />
      <form noValidate className="grid gap-4" onSubmit={submitForm(form)}>
        <Field>
          <FieldLabel htmlFor="newPassword">New password</FieldLabel>
          <form.Field name="newPassword">
            {(field) => (
              <FieldInput
                field={field}
                type="password"
                autoComplete="new-password"
                autoFocus
                hint="At least 8 characters."
              />
            )}
          </form.Field>
        </Field>
        <Button type="submit" className="w-full">
          <BusyLabel>Set password</BusyLabel>
        </Button>
      </form>
    </div>
  );
}
