import { EmailAddress } from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldLabel } from "@sbx/ui/components/field";
import { Text } from "@sbx/ui/components/text";
import { useForm } from "@tanstack/react-form";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { MailCheckIcon } from "lucide-react";
import { useState } from "react";

import { FieldInput } from "../shared/field-input.tsx";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { authCall, authClient, errorMessage } from "./auth-client.ts";

const ForgotPasswordValues = Schema.Struct({ email: EmailAddress });

/** A link to set a new password; also how someone who signs in with GitHub adds one. */
export function ForgotPasswordForm() {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { email: "" },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(ForgotPasswordValues),
      onSubmitAsync: async ({ value }) => {
        try {
          await authCall(
            authClient.requestPasswordReset({ email: value.email, redirectTo: "/reset-password" }),
          );
          return undefined;
        } catch (error) {
          if (error instanceof Error) return { fields: { email: errorMessage(error) } };
          throw error;
        }
      },
    },
    onSubmit: ({ value }) => setSentTo(value.email),
  });
  if (sentTo !== null) {
    return (
      <div className="grid gap-2 text-center">
        <MailCheckIcon aria-hidden="true" className="mx-auto size-6 text-foreground" />
        <SignedOutHeading title="Check your email">
          If {sentTo} has an sbx account, a link is on its way.
        </SignedOutHeading>
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      <SignedOutHeading title="Set a new password">We'll email you a link.</SignedOutHeading>
      <form noValidate className="grid gap-4" onSubmit={submitForm(form)}>
        <Field>
          <FieldLabel htmlFor="email">Email</FieldLabel>
          <form.Field name="email">
            {(field) => <FieldInput field={field} type="email" autoComplete="email" autoFocus />}
          </form.Field>
        </Field>
        <Button type="submit" className="w-full">
          <BusyLabel>Send link</BusyLabel>
        </Button>
      </form>
      <Text render={<p />} className="text-center">
        <Link to="/sign-in" className="ix-link text-foreground">
          Back to sign in
        </Link>
      </Text>
    </div>
  );
}
