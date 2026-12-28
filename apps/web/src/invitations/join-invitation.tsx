import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  EnteredPassword,
  type InvitationId,
  InvitationNotFound,
  type InvitationPreview,
  NewPassword,
  OrganizationId,
  PersonName,
} from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import { Text } from "@sbx/ui/components/text";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { ContinueWithGitHub } from "../account/continue-with-github.tsx";
import { useEnterOrganization } from "../organizations/use-enter-organization.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { invitationPreviewQuery } from "./invitation-queries.ts";
import { NoLongerValid } from "./no-longer-valid.tsx";
import { SignedOutLoading } from "../shared/signed-out-loading.tsx";

type JoinMode = "sign-in" | "existing-account" | undefined;

/** Joining while signed out: a new account for the invited address, or signing in with it. */
export function JoinInvitation(props: {
  invitationId: InvitationId;
  /** From the invitation's email: it proves the address, which the id alone doesn't. */
  invitationKey: string | undefined;
  mode: JoinMode;
  /** What went wrong signing in with GitHub, as Better Auth reports it. */
  error: string | undefined;
  onJoining: (joining: boolean) => void;
}) {
  const invitationPreview = useQuery(invitationPreviewQuery(props.invitationId));
  if (invitationPreview.isPending) {
    return <SignedOutLoading />;
  }
  if (invitationPreview.isError) {
    if (invitationPreview.error instanceof InvitationNotFound) return <NoLongerValid />;
    return (
      <SignedOutHeading title="The invitation didn't open">
        {errorMessage(invitationPreview.error)}
      </SignedOutHeading>
    );
  }
  if (props.mode === undefined) {
    return (
      <InvitedSignUp
        invitationId={props.invitationId}
        invitationKey={props.invitationKey}
        invitationPreview={invitationPreview.data}
        error={props.error}
        onJoining={props.onJoining}
      />
    );
  }
  return (
    <InvitedSignIn
      invitationId={props.invitationId}
      invitationPreview={invitationPreview.data}
      error={props.error}
      existingAccount={props.mode === "existing-account"}
    />
  );
}

const InvitedSignUpValues = Schema.Struct({ name: PersonName, password: NewPassword });

function InvitedSignUp(props: {
  invitationId: InvitationId;
  invitationKey: string | undefined;
  invitationPreview: InvitationPreview;
  error: string | undefined;
  onJoining: (joining: boolean) => void;
}) {
  const navigate = useNavigate();
  const enterOrganization = useEnterOrganization();
  const { email, organizationName, inviterName } = props.invitationPreview;
  let here = `/invitations/${props.invitationId}`;
  // Coming back from GitHub keeps the key, for signing up with a password after all.
  if (props.invitationKey !== undefined) {
    here = `${here}?${new URLSearchParams({ key: props.invitationKey }).toString()}`;
  }
  const form = useForm({
    defaultValues: { name: "", password: "" },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(InvitedSignUpValues),
      onSubmitAsync: async ({ value }) => {
        props.onJoining(true);
        try {
          // The server reads `invitationId` and `invitationKey` to verify the address; the client's
          // type doesn't list them.
          const signUpBody = {
            name: value.name.trim(),
            email,
            password: value.password,
            invitationId: props.invitationId,
            invitationKey: props.invitationKey,
          };
          const created = await authCall(authClient.signUp.email(signUpBody));
          // An address with an account already: Better Auth answers as if it made one, unverified.
          if (!created.user.emailVerified) {
            props.onJoining(false);
            await navigate({
              to: "/invitations/$invitationId",
              params: { invitationId: props.invitationId },
              search: { mode: "existing-account" },
            });
            return { form: "existing-account" };
          }
          await authCall(authClient.signIn.email({ email, password: value.password }));
          const accepted = await authCall(
            authClient.organization.acceptInvitation({ invitationId: props.invitationId }),
          );
          captureAnalyticsEvent("invitation accepted", { from: "invitation link" });
          await enterOrganization(
            Schema.decodeSync(OrganizationId)(accepted.member.organizationId),
          );
          return undefined;
        } catch (error) {
          props.onJoining(false);
          if (error instanceof Error) return { fields: { password: errorMessage(error) } };
          throw error;
        }
      },
    },
    onSubmit: () => {
      toast.success(`You joined ${organizationName}`);
      props.onJoining(false);
    },
  });
  return (
    <div className="grid gap-6">
      <SignedOutHeading title={`Join ${organizationName}`}>
        {inviterName} invited you to sbx.
      </SignedOutHeading>
      <ContinueWithGitHub redirect={here} error={props.error} />
      <form noValidate className="grid gap-4" onSubmit={submitForm(form, { leavesPage: true })}>
        <FieldGroup>
          <InvitedAddress email={email} />
          <Field>
            <FieldLabel htmlFor="name">Name</FieldLabel>
            <form.Field name="name">
              {(field) => <FieldInput field={field} autoComplete="name" autoFocus />}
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
          <BusyLabel>Create account and join</BusyLabel>
        </Button>
      </form>
      <Text render={<p />} className="text-center">
        Have an account?{" "}
        <Link
          to="/invitations/$invitationId"
          params={{ invitationId: props.invitationId }}
          search={{ mode: "sign-in" }}
          className="ix-link text-foreground"
        >
          Sign in to join
        </Link>
      </Text>
    </div>
  );
}

const InvitedSignInValues = Schema.Struct({ password: EnteredPassword });

/** Once signed in, the page answers the invitation (`AnswerInvitation`). */
function InvitedSignIn(props: {
  invitationId: InvitationId;
  invitationPreview: InvitationPreview;
  error: string | undefined;
  existingAccount: boolean;
}) {
  const queryClient = useQueryClient();
  const { email, organizationName } = props.invitationPreview;
  const form = useForm({
    defaultValues: { password: "" },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(InvitedSignInValues),
      onSubmitAsync: async ({ value }) => {
        try {
          await authCall(authClient.signIn.email({ email, password: value.password }));
          return undefined;
        } catch (error) {
          if (error instanceof Error) return { fields: { password: errorMessage(error) } };
          throw error;
        }
      },
    },
    onSubmit: () => queryClient.clear(),
  });
  let line = "Sign in to join.";
  if (props.existingAccount) line = `${email} has an sbx account. Sign in to join.`;
  return (
    <div className="grid gap-6">
      <SignedOutHeading title={`Join ${organizationName}`}>{line}</SignedOutHeading>
      <ContinueWithGitHub redirect={`/invitations/${props.invitationId}`} error={props.error} />
      <form noValidate className="grid gap-4" onSubmit={submitForm(form, { leavesPage: true })}>
        <FieldGroup>
          <InvitedAddress email={email} />
          <Field>
            <div className="flex items-baseline justify-between gap-2">
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <Link to="/forgot-password" className="ix-link text-sm text-muted-foreground">
                Forgot it?
              </Link>
            </div>
            <form.Field name="password">
              {(field) => (
                <FieldInput
                  field={field}
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                />
              )}
            </form.Field>
          </Field>
        </FieldGroup>
        <Button type="submit" className="w-full">
          <BusyLabel>Sign in and join</BusyLabel>
        </Button>
      </form>
    </div>
  );
}

/** The invitation fixes the address; a password manager still reads it as the username. */
function InvitedAddress(props: { email: string }) {
  return (
    <Field>
      <FieldLabel htmlFor="email">Email</FieldLabel>
      <Input id="email" type="email" autoComplete="username" value={props.email} readOnly />
    </Field>
  );
}
