import type { OrganizationId } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@sbx/ui/components/card";
import { Spinner } from "@sbx/ui/components/spinner";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@sbx/ui/components/table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { InvitationRow } from "./invitation-row.tsx";
import { InviteDialog } from "./invite-dialog.tsx";
import { MemberRow } from "./member-row.tsx";
import { useMembers } from "./use-members.ts";

export function PeopleCard({ organizationId }: { organizationId: OrganizationId }) {
  const queryClient = useQueryClient();
  const session = authClient.useSession();
  const members = useMembers(organizationId);
  const pendingInvitations = useQuery({
    queryKey: ["invitations", organizationId],
    queryFn: () => authCall(authClient.organization.listInvitations({ query: { organizationId } })),
    select: (all) =>
      all.filter(
        (invitation) =>
          invitation.status === "pending" && new Date(invitation.expiresAt) > new Date(),
      ),
  });
  const removeMember = useMutation({
    mutationFn: (memberId: string) =>
      authCall(authClient.organization.removeMember({ memberIdOrEmail: memberId, organizationId })),
    onSuccess: () => {
      toast.success("Removed from the organization");
      return queryClient.invalidateQueries({ queryKey: ["members"] });
    },
    onError: (error) => toast.error(`Could not remove: ${errorMessage(error)}`),
  });
  const cancelInvitation = useMutation({
    mutationFn: (invitationId: string) =>
      authCall(authClient.organization.cancelInvitation({ invitationId })),
    onSuccess: () => {
      toast.success("Invitation cancelled");
      return queryClient.invalidateQueries({ queryKey: ["invitations"] });
    },
    onError: (error) => toast.error(`Could not cancel: ${errorMessage(error)}`),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>People</CardTitle>
        <CardDescription>
          Members of your organization and invitations not yet accepted.
        </CardDescription>
        <CardAction>
          <InviteDialog organizationId={organizationId} />
        </CardAction>
      </CardHeader>
      <CardContent>
        {(members.isPending || pendingInvitations.isPending) && <Spinner />}
        {members.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not load members</AlertTitle>
            <AlertDescription>{errorMessage(members.error)}</AlertDescription>
          </Alert>
        )}
        {pendingInvitations.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not load invitations</AlertTitle>
            <AlertDescription>{errorMessage(pendingInvitations.error)}</AlertDescription>
          </Alert>
        )}
        {(members.isSuccess || pendingInvitations.isSuccess) && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.data?.members.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  isYou={member.userId === session.data?.user.id}
                  removing={removeMember.isPending}
                  onRemove={(done) => removeMember.mutate(member.id, { onSuccess: done })}
                />
              ))}
              {pendingInvitations.data?.map((invitation) => (
                <InvitationRow
                  key={invitation.id}
                  invitation={invitation}
                  cancelling={cancelInvitation.isPending}
                  onCancel={(done) => cancelInvitation.mutate(invitation.id, { onSuccess: done })}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
