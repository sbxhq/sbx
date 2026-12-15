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
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@sbx/ui/components/item";
import { Spinner } from "@sbx/ui/components/spinner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";

export function MyInvitationsCard() {
  const queryClient = useQueryClient();
  const myInvitations = useQuery({
    queryKey: ["user-invitations"],
    queryFn: () => authCall(authClient.organization.listUserInvitations()),
  });
  const acceptInvitation = useMutation({
    mutationFn: async (invitation: { id: string; organizationId: string }) => {
      await authCall(authClient.organization.acceptInvitation({ invitationId: invitation.id }));
      await authCall(
        authClient.organization.setActive({ organizationId: invitation.organizationId }),
      );
    },
    // Joining switches organization, so cached lists of the previous one go back to loading; a
    // draft open in the previous organization belongs to a repository the new one doesn't have.
    onSuccess: () => {
      toast.success("You joined the organization");
      return queryClient.resetQueries();
    },
    onError: (error) => {
      toast.error(`Could not accept: ${errorMessage(error)}`);
      // The accept, or the switch itself, may have gone through before the answer was lost, so
      // anything can be stale; refetching keeps what is shown, drafts included, until it answers.
      return queryClient.invalidateQueries();
    },
  });
  const declineInvitation = useMutation({
    mutationFn: (invitationId: string) =>
      authCall(authClient.organization.rejectInvitation({ invitationId })),
    onSuccess: () => {
      toast.success("Invitation declined");
      return queryClient.invalidateQueries({ queryKey: ["user-invitations"] });
    },
    onError: (error) => toast.error(`Could not decline: ${errorMessage(error)}`),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Invitations</CardTitle>
        <CardDescription>Organizations that invited you.</CardDescription>
      </CardHeader>
      <CardContent>
        {myInvitations.isPending && <Spinner />}
        {myInvitations.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not load your invitations</AlertTitle>
            <AlertDescription>{errorMessage(myInvitations.error)}</AlertDescription>
          </Alert>
        )}
        {myInvitations.data?.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Inbox />
              </EmptyMedia>
              <EmptyTitle>No pending invitations</EmptyTitle>
              <EmptyDescription>When someone invites you, it shows up here.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        <ItemGroup>
          {myInvitations.data?.map((invitation) => (
            <InvitationItem
              key={invitation.id}
              invitation={invitation}
              answering={acceptInvitation.isPending || declineInvitation.isPending}
              declining={declineInvitation.isPending}
              onAccept={() => acceptInvitation.mutate(invitation)}
              onDecline={(done) => declineInvitation.mutate(invitation.id, { onSuccess: done })}
            />
          ))}
        </ItemGroup>
      </CardContent>
    </Card>
  );
}

function InvitationItem(props: {
  invitation: { organizationName: string; email: string };
  answering: boolean;
  declining: boolean;
  onAccept: () => void;
  onDecline: (done: () => void) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <Item variant="outline">
      <ItemContent>
        <ItemTitle>{props.invitation.organizationName}</ItemTitle>
        <ItemDescription>Sent to {props.invitation.email}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button disabled={props.answering} onClick={props.onAccept}>
          Accept
        </Button>
        <Button variant="outline" disabled={props.answering} onClick={() => setConfirming(true)}>
          Decline
        </Button>
      </ItemActions>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Decline the invitation to ${props.invitation.organizationName}?`}
        description="You won't join this organization. Someone there can invite you again."
        confirmLabel="Decline"
        pending={props.declining}
        onConfirm={() => props.onDecline(() => setConfirming(false))}
      />
    </Item>
  );
}
