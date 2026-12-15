import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@sbx/ui/components/card";
import { Spinner } from "@sbx/ui/components/spinner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { AuthError, authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { useSignOut } from "../account/use-sign-out.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { NoLongerValid } from "./no-longer-valid.tsx";

export function AnswerInvitation({ invitationId, email }: { invitationId: string; email: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const invitation = useQuery({
    queryKey: ["invitation", invitationId],
    queryFn: () => authCall(authClient.organization.getInvitation({ query: { id: invitationId } })),
    retry: false,
  });
  const acceptInvitation = useMutation({
    mutationFn: async (organizationId: string) => {
      await authCall(authClient.organization.acceptInvitation({ invitationId }));
      await authCall(authClient.organization.setActive({ organizationId }));
    },
    onSuccess: async () => {
      queryClient.clear();
      toast.success("You joined the organization");
      await navigate({ to: "/" });
    },
  });
  const [confirmingDecline, setConfirmingDecline] = useState(false);
  const declineInvitation = useMutation({
    mutationFn: () => authCall(authClient.organization.rejectInvitation({ invitationId })),
    onSuccess: async () => {
      toast.success("Invitation declined");
      await navigate({ to: "/" });
    },
  });

  if (invitation.isPending) return <Spinner />;
  if (invitation.isError) {
    return <InvitationProblem invitationId={invitationId} error={invitation.error} email={email} />;
  }
  const answerError = acceptInvitation.error ?? declineInvitation.error;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Join {invitation.data.organizationName}</CardTitle>
        <CardDescription>
          {invitation.data.inviterEmail} invited you ({invitation.data.email}) to their organization
          on sbx.
        </CardDescription>
      </CardHeader>
      {answerError && (
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Could not answer the invitation</AlertTitle>
            <AlertDescription>{errorMessage(answerError)}</AlertDescription>
          </Alert>
        </CardContent>
      )}
      <CardFooter>
        <div className="flex gap-2">
          <Button
            disabled={acceptInvitation.isPending || declineInvitation.isPending}
            onClick={() => acceptInvitation.mutate(invitation.data.organizationId)}
          >
            Accept
          </Button>
          <Button
            variant="outline"
            disabled={acceptInvitation.isPending || declineInvitation.isPending}
            onClick={() => setConfirmingDecline(true)}
          >
            Decline
          </Button>
        </div>
      </CardFooter>
      <ConfirmDialog
        open={confirmingDecline}
        onOpenChange={setConfirmingDecline}
        title={`Decline the invitation to ${invitation.data.organizationName}?`}
        description="You won't join this organization. Someone there can invite you again."
        confirmLabel="Decline"
        pending={declineInvitation.isPending}
        onConfirm={() => declineInvitation.mutate()}
      />
    </Card>
  );
}

function InvitationProblem(props: { invitationId: string; error: Error; email: string }) {
  const { invitationId, error, email } = props;
  const signOut = useSignOut(`/invitations/${invitationId}`);
  const code = error instanceof AuthError && error.code;

  if (code === "YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>This invitation is for someone else</CardTitle>
          <CardDescription>
            You are signed in as {email}, but the invitation was sent to another address. Sign out
            and sign in with the address it was sent to.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <div className="flex gap-2">
            <Button disabled={signOut.isPending} onClick={() => signOut.mutate()}>
              Sign out
            </Button>
            <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
              Go home
            </Button>
          </div>
        </CardFooter>
      </Card>
    );
  }
  if (code === "INVITATION_NOT_FOUND") return <NoLongerValid />;
  return (
    <Alert variant="destructive">
      <AlertTitle>Could not open the invitation</AlertTitle>
      <AlertDescription>{errorMessage(error)}</AlertDescription>
    </Alert>
  );
}
