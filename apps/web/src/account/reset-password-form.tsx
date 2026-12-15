import { NewPassword } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@sbx/ui/components/card";
import {
  Empty,
  EmptyContent,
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
import { KeyRound } from "lucide-react";

import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { AuthError, authCall, authClient, errorMessage } from "./auth-client.ts";

const ResetPasswordValues = Schema.Struct({ newPassword: NewPassword });

export function ResetPasswordForm({ token }: { token: string | undefined }) {
  const resetPassword = useMutation({
    mutationFn: (values: typeof ResetPasswordValues.Type) =>
      authCall(authClient.resetPassword({ newPassword: values.newPassword, token })),
  });
  const form = useForm({
    defaultValues: { newPassword: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(ResetPasswordValues) },
    onSubmit: ({ value }) => resetPassword.mutate(value),
  });

  if (token === undefined) return <LinkExpired />;
  if (resetPassword.error instanceof AuthError && resetPassword.error.code === "INVALID_TOKEN") {
    return <LinkExpired />;
  }
  if (resetPassword.isSuccess) return <PasswordSet />;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Choose a password</CardTitle>
        <CardDescription>
          At least 8 characters. You&apos;ll sign in with your email and this password.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="newPassword">New password</FieldLabel>
              <form.Field name="newPassword">
                {(field) => (
                  <FieldInput field={field} type="password" autoComplete="new-password" />
                )}
              </form.Field>
            </Field>
            {resetPassword.isError && (
              <Alert variant="destructive">
                <AlertTitle>Could not set the password</AlertTitle>
                <AlertDescription>{errorMessage(resetPassword.error)}</AlertDescription>
              </Alert>
            )}
            <Field>
              <Button type="submit" disabled={resetPassword.isPending}>
                Set password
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

function PasswordSet() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <KeyRound />
        </EmptyMedia>
        <EmptyTitle>Your password is set</EmptyTitle>
        <EmptyDescription>Sign in with your email and the new password.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button nativeButton={false} render={<Link to="/sign-in" />}>
          Sign in
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function LinkExpired() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <KeyRound />
        </EmptyMedia>
        <EmptyTitle>This link no longer works</EmptyTitle>
        <EmptyDescription>
          A link works once, for an hour. Ask for a new one to choose your password.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button nativeButton={false} render={<Link to="/forgot-password" />}>
          Send a new link
        </Button>
      </EmptyContent>
    </Empty>
  );
}
