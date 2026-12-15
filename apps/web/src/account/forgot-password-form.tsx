import { EmailAddress } from "@sbx/contract";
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
import { authCall, authClient, errorMessage } from "./auth-client.ts";

const ForgotPasswordValues = Schema.Struct({ email: EmailAddress });

export function ForgotPasswordForm() {
  const requestPasswordLink = useMutation({
    mutationFn: (values: typeof ForgotPasswordValues.Type) =>
      authCall(
        authClient.requestPasswordReset({ email: values.email, redirectTo: "/reset-password" }),
      ),
  });
  const form = useForm({
    defaultValues: { email: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(ForgotPasswordValues) },
    onSubmit: ({ value }) => requestPasswordLink.mutate(value),
  });

  if (requestPasswordLink.isSuccess) {
    return <CheckYourEmail email={requestPasswordLink.variables.email} />;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Choose a new password</CardTitle>
        <CardDescription>
          We&apos;ll email you a link to choose one. Signed up with GitHub? The same link adds a
          password.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <form.Field name="email">
                {(field) => <FieldInput field={field} type="email" autoComplete="email" />}
              </form.Field>
            </Field>
            {requestPasswordLink.isError && (
              <Alert variant="destructive">
                <AlertTitle>Could not send the link</AlertTitle>
                <AlertDescription>{errorMessage(requestPasswordLink.error)}</AlertDescription>
              </Alert>
            )}
            <Field>
              <Button type="submit" disabled={requestPasswordLink.isPending}>
                Send link
              </Button>
              <FieldDescription className="text-center">
                Remembered it? <Link to="/sign-in">Sign in</Link>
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
        <EmptyTitle>Check your email</EmptyTitle>
        <EmptyDescription>
          If an account uses {email}, we sent it a link to choose a password. It works for an hour.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
