import { EnteredPassword, type InvitationId, type InvitationPreview } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@sbx/ui/components/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { authCall, authClient } from "../account/auth-client.ts";
import { SignInStatus } from "../account/sign-in-status.tsx";
import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { ContinueWithGitHub } from "../account/continue-with-github.tsx";
import { InvitedAddress } from "./invited-address.tsx";

const InvitedSignInValues = Schema.Struct({ password: EnteredPassword });

export function InvitedSignInForm(props: {
  invitationId: InvitationId;
  invitationPreview: InvitationPreview;
  error: string | undefined;
  existingAccount: boolean;
}) {
  const queryClient = useQueryClient();
  const { email, organizationName, inviterName } = props.invitationPreview;
  const signIn = useMutation({
    mutationFn: (values: typeof InvitedSignInValues.Type) =>
      authCall(authClient.signIn.email({ email, password: values.password })),
    onSuccess: () => queryClient.clear(),
  });
  const form = useForm({
    defaultValues: { password: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(InvitedSignInValues) },
    onSubmit: ({ value }) => signIn.mutate(value),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in to join {organizationName}</CardTitle>
        <CardDescription>{inviterName} invited you to sbx.</CardDescription>
      </CardHeader>
      <CardContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <InvitedAddress email={email} />
            <ContinueWithGitHub
              redirect={`/invitations/${props.invitationId}`}
              error={props.error}
            />
            <Field>
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <form.Field name="password">
                {(field) => (
                  <FieldInput field={field} type="password" autoComplete="current-password" />
                )}
              </form.Field>
            </Field>
            {props.existingAccount && signIn.error === null && (
              <Alert>
                <AlertTitle>You already have an account</AlertTitle>
                <AlertDescription>
                  There is an account for {email}. Sign in to join.
                </AlertDescription>
              </Alert>
            )}
            <SignInStatus error={signIn.error} />
            <Field>
              <Button type="submit" disabled={signIn.isPending}>
                Sign in
              </Button>
              <FieldDescription className="text-center">
                Don&apos;t have an account?{" "}
                <Link to="/invitations/$invitationId" params={{ invitationId: props.invitationId }}>
                  Create one
                </Link>
              </FieldDescription>
            </Field>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
