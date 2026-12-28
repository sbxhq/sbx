import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { EmailAddress, NewPassword, PersonName } from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { Text } from "@sbx/ui/components/text";
import { useForm } from "@tanstack/react-form";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { MailCheckIcon } from "lucide-react";
import { useState } from "react";

import { FieldInput } from "../shared/field-input.tsx";
import { privacyUrl, termsUrl } from "../shared/legal-links.ts";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { authCall, authClient, errorMessage, pathInsideApp } from "./auth-client.ts";
import { ContinueWithGitHub } from "./continue-with-github.tsx";

const SignUpValues = Schema.Struct({
  name: PersonName,
  email: EmailAddress,
  password: NewPassword,
});

/** A new account; the email's link finishes it. */
export function SignUpForm(props: { redirect: string | undefined; error: string | undefined }) {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { name: "", email: "", password: "" },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(SignUpValues),
      onSubmitAsync: async ({ value }) => {
        try {
          await authCall(
            authClient.signUp.email({
              ...value,
              name: value.name.trim(),
              callbackURL: pathInsideApp(props.redirect),
            }),
          );
          return undefined;
        } catch (error) {
          if (error instanceof Error) return { fields: { email: errorMessage(error) } };
          throw error;
        }
      },
    },
    onSubmit: ({ value }) => {
      captureAnalyticsEvent("sign up started");
      setSentTo(value.email);
    },
  });
  if (sentTo !== null) {
    return (
      <div className="grid gap-2 text-center">
        <MailCheckIcon aria-hidden="true" className="mx-auto size-6 text-foreground" />
        <SignedOutHeading title="Check your email">
          We sent a link to {sentTo}. Open it to finish signing up.
        </SignedOutHeading>
      </div>
    );
  }
  return (
    <div className="grid gap-6">
      <SignedOutHeading title="Create your account" />
      <ContinueWithGitHub redirect={props.redirect} error={props.error} />
      <form noValidate className="grid gap-4" onSubmit={submitForm(form)}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="name">Name</FieldLabel>
            <form.Field name="name">
              {(field) => <FieldInput field={field} autoComplete="name" autoFocus />}
            </form.Field>
          </Field>
          <Field>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <form.Field name="email">
              {(field) => <FieldInput field={field} type="email" autoComplete="email" />}
            </form.Field>
          </Field>
          <Field>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <form.Field name="password">
              {(field) => (
                <FieldInput
                  field={field}
                  type="password"
                  autoComplete="new-password"
                  hint="At least 8 characters."
                />
              )}
            </form.Field>
          </Field>
        </FieldGroup>
        <Button type="submit" className="w-full">
          <BusyLabel>Create account</BusyLabel>
        </Button>
      </form>
      <Text variant="detail" render={<p />} className="text-center">
        By creating an account, you agree to the{" "}
        <a href={termsUrl} className="ix-link">
          Terms of service
        </a>{" "}
        and acknowledge the{" "}
        <a href={privacyUrl} className="ix-link">
          Privacy policy
        </a>
        .
      </Text>
      <Text render={<p />} className="text-center">
        Have an account?{" "}
        <Link
          to="/sign-in"
          search={{ redirect: props.redirect }}
          className="ix-link text-foreground"
        >
          Sign in
        </Link>
      </Text>
    </div>
  );
}
