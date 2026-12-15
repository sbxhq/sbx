import { EmailAddress, NewPassword, PersonName } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@sbx/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { MailCheck } from "lucide-react";

import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { authCall, authClient, errorMessage, pathInsideApp } from "./auth-client.ts";
import { ContinueWithGitHub } from "./continue-with-github.tsx";

const SignUpValues = Schema.Struct({
  name: PersonName,
  email: EmailAddress,
  password: NewPassword,
});

export function SignUpForm({
  redirect,
  error,
}: {
  redirect: string | undefined;
  error: string | undefined;
}) {
  const signUp = useMutation({
    mutationFn: (values: typeof SignUpValues.Type) =>
      authCall(
        authClient.signUp.email({
          ...values,
          name: values.name.trim(),
          callbackURL: pathInsideApp(redirect),
        }),
      ),
  });
  const form = useForm({
    defaultValues: { name: "", email: "", password: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(SignUpValues) },
    onSubmit: ({ value }) => signUp.mutate(value),
  });

  if (signUp.isSuccess) return <CheckYourEmail email={signUp.variables.email} />;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Create an account</CardTitle>
        <CardDescription>Enter your information below to create your account</CardDescription>
      </CardHeader>
      <CardContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <ContinueWithGitHub redirect={redirect} error={error} />
            <Field>
              <FieldLabel htmlFor="name">Full Name</FieldLabel>
              <form.Field name="name">
                {(field) => <FieldInput field={field} autoComplete="name" />}
              </form.Field>
            </Field>
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <form.Field name="email">
                {(field) => <FieldInput field={field} type="email" autoComplete="email" />}
              </form.Field>
              <FieldDescription>We&apos;ll send a link to confirm this address.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <form.Field name="password">
                {(field) => (
                  <FieldInput field={field} type="password" autoComplete="new-password" />
                )}
              </form.Field>
              <FieldDescription>Must be at least 8 characters long.</FieldDescription>
            </Field>
            {signUp.isError && (
              <Alert variant="destructive">
                <AlertTitle>Could not create the account</AlertTitle>
                <AlertDescription>{errorMessage(signUp.error)}</AlertDescription>
              </Alert>
            )}
            <Field>
              <Button type="submit" disabled={signUp.isPending}>
                Create Account
              </Button>
              <FieldDescription className="text-center">
                Already have an account?{" "}
                <Link to="/sign-in" search={{ redirect }}>
                  Sign in
                </Link>
              </FieldDescription>
            </Field>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

function CheckYourEmail({ email }: { email: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MailCheck />
        </EmptyMedia>
        <EmptyTitle>Check your email to confirm your address</EmptyTitle>
        <EmptyDescription>
          We sent a confirmation link to {email}. Open it to finish signing up.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
