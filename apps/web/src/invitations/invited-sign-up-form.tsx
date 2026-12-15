import { type InvitationId, type InvitationPreview, NewPassword, PersonName } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@sbx/ui/components/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { ContinueWithGitHub } from "../account/continue-with-github.tsx";
import { InvitedAddress } from "./invited-address.tsx";

const InvitedSignUpValues = Schema.Struct({ name: PersonName, password: NewPassword });

export function InvitedSignUpForm(props: {
  invitationId: InvitationId;
  invitationPreview: InvitationPreview;
  error: string | undefined;
  onJoining: (joining: boolean) => void;
  onExistingAccount: () => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { email, organizationName, inviterName } = props.invitationPreview;
  const joinOrganization = useMutation({
    mutationFn: async (values: typeof InvitedSignUpValues.Type) => {
      props.onJoining(true);
      const signUpBody = {
        name: values.name.trim(),
        email,
        password: values.password,
        invitationId: props.invitationId,
      };
      const created = await authCall(authClient.signUp.email(signUpBody));
      if (!created.user.emailVerified) return { joined: false };
      await authCall(authClient.signIn.email({ email, password: values.password }));
      const accepted = await authCall(
        authClient.organization.acceptInvitation({ invitationId: props.invitationId }),
      );
      await authCall(
        authClient.organization.setActive({ organizationId: accepted.member.organizationId }),
      );
      return { joined: true };
    },
    onSuccess: async ({ joined }) => {
      if (!joined) {
        props.onJoining(false);
        await props.onExistingAccount();
        return;
      }
      queryClient.clear();
      toast.success(`You joined ${organizationName}`);
      await navigate({ to: "/" });
      props.onJoining(false);
    },
    onError: () => props.onJoining(false),
  });
  const form = useForm({
    defaultValues: { name: "", password: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(InvitedSignUpValues) },
    onSubmit: ({ value }) => joinOrganization.mutate(value),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Join {organizationName}</CardTitle>
        <CardDescription>
          {inviterName} invited you to sbx. Create your account to join.
        </CardDescription>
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
              <FieldLabel htmlFor="name">Full Name</FieldLabel>
              <form.Field name="name">
                {(field) => <FieldInput field={field} autoComplete="name" />}
              </form.Field>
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
            {joinOrganization.isError && (
              <Alert variant="destructive">
                <AlertTitle>Could not create the account</AlertTitle>
                <AlertDescription>{errorMessage(joinOrganization.error)}</AlertDescription>
              </Alert>
            )}
            <Field>
              <Button type="submit" disabled={joinOrganization.isPending}>
                Create Account
              </Button>
              <FieldDescription className="text-center">
                Already have an account?{" "}
                <Link
                  to="/invitations/$invitationId"
                  params={{ invitationId: props.invitationId }}
                  search={{ mode: "sign-in" }}
                >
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
