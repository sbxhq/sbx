import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { FieldError } from "@sbx/ui/components/field";
import { OrganizationId } from "@sbx/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { UserRoundXIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { toast } from "sonner";

import { AuthError, authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { useSignOut } from "../account/use-sign-out.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { SignedOutMessage } from "../shared/signed-out-message.tsx";
import { SignedOutActions } from "../shared/signed-out-actions.tsx";
import { SignedOutIcon } from "../shared/signed-out-icon.tsx";
import { useEnterOrganization } from "../organizations/use-enter-organization.ts";
import { invitationQuery } from "./invitation-queries.ts";
import { NoLongerValid } from "./no-longer-valid.tsx";
import { invitationsToMeQuery } from "./use-invitations-to-me.ts";
import { SignedOutLoading } from "../shared/signed-out-loading.tsx";

/** Signed in: join the invitation's team, or decline it. */
export function AnswerInvitation(props: { invitationId: string; email: string }) {
  const { invitationId } = props;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const enterOrganization = useEnterOrganization();
  const [declining, setDeclining] = useState(false);
  const [joinFailure, setJoinFailure] = useState<string | null>(null);
  const invitation = useQuery(invitationQuery(invitationId));
  const acceptInvitation = async (organizationId: OrganizationId) => {
    setJoinFailure(null);
    await authCall(authClient.organization.acceptInvitation({ invitationId }));
    captureAnalyticsEvent("invitation accepted", { from: "invitation link" });
    await enterOrganization(organizationId);
  };
  if (invitation.isPending) {
    return <SignedOutLoading />;
  }
  if (invitation.isError) {
    return (
      <InvitationProblem invitationId={invitationId} error={invitation.error} email={props.email} />
    );
  }
  const { organizationName, organizationId, inviterEmail } = invitation.data;
  return (
    <div className="grid gap-6">
      <SignedOutHeading title={`Join ${organizationName}`}>
        {inviterEmail} invited {invitation.data.email}.
      </SignedOutHeading>
      <div className="grid gap-2">
        <BusyButton
          className="w-full"
          onAction={() => acceptInvitation(Schema.decodeSync(OrganizationId)(organizationId))}
          onError={(error) => setJoinFailure(errorMessage(error))}
        >
          Join {organizationName}
        </BusyButton>
        <Button variant="outline" className="w-full" onClick={() => setDeclining(true)}>
          Decline
        </Button>
        <FieldError className="text-center">{joinFailure}</FieldError>
      </div>
      <ConfirmDialog
        open={declining}
        onOpenChange={setDeclining}
        title={`Decline ${organizationName}?`}
        description="They can invite you again."
        confirmLabel="Decline"
        onConfirm={async () => {
          await authCall(authClient.organization.rejectInvitation({ invitationId }));
          captureAnalyticsEvent("invitation declined");
          toast.success("Invitation declined");
          await queryClient.invalidateQueries({ queryKey: invitationsToMeQuery.queryKey });
          await navigate({ to: "/" });
        }}
      />
    </div>
  );
}

function InvitationProblem(props: { invitationId: string; error: Error; email: string }) {
  const signOut = useSignOut(`/invitations/${props.invitationId}`);
  if (props.error instanceof AuthError && props.error.code === "INVITATION_NOT_FOUND") {
    return <NoLongerValid />;
  }
  if (
    !(props.error instanceof AuthError) ||
    props.error.code !== "YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION"
  ) {
    return (
      <SignedOutHeading title="The invitation didn't open">
        {errorMessage(props.error)}
      </SignedOutHeading>
    );
  }
  return (
    <SignedOutMessage>
      <SignedOutIcon>
        <UserRoundXIcon />
      </SignedOutIcon>
      <SignedOutHeading title="This invitation is for another address">
        You're signed in as {props.email}. Sign in with the address it was sent to.
      </SignedOutHeading>
      <SignedOutActions>
        <>
          {/* useSignOut shows its own failure. */}
          <BusyButton
            className="w-full"
            onAction={() => signOut.mutateAsync().then(() => undefined)}
            onError={() => undefined}
          >
            Sign out
          </BusyButton>
          <Button
            variant="outline"
            className="w-full"
            nativeButton={false}
            render={<Link to="/" />}
          >
            Go to sbx
          </Button>
        </>
      </SignedOutActions>
    </SignedOutMessage>
  );
}
