import { type InvitationId, InvitationNotFound } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Spinner } from "@sbx/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { InvitedSignInForm } from "./invited-sign-in-form.tsx";
import { InvitedSignUpForm } from "./invited-sign-up-form.tsx";
import { NoLongerValid } from "./no-longer-valid.tsx";

export type JoinMode = "sign-in" | "existing-account" | undefined;

export function JoinInvitation(props: {
  invitationId: InvitationId;
  mode: JoinMode;
  /** What went wrong signing in with GitHub, as Better Auth reports it. */
  error: string | undefined;
  onJoining: (joining: boolean) => void;
}) {
  const navigate = useNavigate();
  const invitationPreview = useQuery({
    queryKey: ["invitation-preview", props.invitationId],
    queryFn: ({ signal }) =>
      runApi(
        (client) => client.invitation.preview({ params: { invitationId: props.invitationId } }),
        signal,
      ),
    retry: false,
  });

  if (invitationPreview.isPending) return <Spinner />;
  if (invitationPreview.isError) {
    if (invitationPreview.error instanceof InvitationNotFound) return <NoLongerValid />;
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not open the invitation</AlertTitle>
        <AlertDescription>{errorMessage(invitationPreview.error)}</AlertDescription>
      </Alert>
    );
  }
  if (props.mode === undefined) {
    return (
      <InvitedSignUpForm
        invitationId={props.invitationId}
        invitationPreview={invitationPreview.data}
        error={props.error}
        onJoining={props.onJoining}
        onExistingAccount={() =>
          navigate({
            to: "/invitations/$invitationId",
            params: { invitationId: props.invitationId },
            search: { mode: "existing-account" },
          })
        }
      />
    );
  }
  return (
    <InvitedSignInForm
      invitationId={props.invitationId}
      invitationPreview={invitationPreview.data}
      error={props.error}
      existingAccount={props.mode === "existing-account"}
    />
  );
}
