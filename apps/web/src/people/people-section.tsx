import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { type OrganizationRole, Plans, UserId } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { DropdownMenuItem } from "@sbx/ui/components/dropdown-menu";
import { Initial } from "@sbx/ui/components/strip";
import {
  Tray,
  TrayRow,
  TrayRowDetail,
  TrayRowState,
  TrayRowText,
  TrayRowTitle,
} from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon, Trash2Icon, UserMinusIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { billingQuery, useBilling } from "../billing/use-billing.ts";
import { HeaderActions } from "../settings/header-actions.tsx";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMenu } from "../shared/row-menu.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { runApi } from "../shared/run-api.ts";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { TrayFooter } from "../shared/tray-footer.tsx";
import { TrayFooterText } from "../shared/tray-footer-text.tsx";
import { invitationsQuery } from "./invitations-query.ts";
import { InviteDialog } from "./invite-dialog.tsx";
import { RoleSelect } from "./role-select.tsx";
import { assignableRoles } from "./roles.ts";
import { membersQuery, useMembers } from "./use-members.ts";

const isUserId = Schema.is(UserId);

/** "3 of 4 seats used": only for who sees billing, on the plan that pays per seat. */
const seatNoteOf = (used: number, seats: number | null) => {
  if (seats === null) return null;
  if (used >= seats) return `All ${seats} seats used. Inviting adds one to the next bill.`;
  return `${used} of ${seats} seats used`;
};

/** Everyone in the team: the role in its own column, removing or revoking behind ⋯. */
export function PeopleSection() {
  const queryClient = useQueryClient();
  const currentAccount = useCurrentAccount();
  const organization = currentAccount.data?.currentOrganization;
  const role = currentAccount.data?.role;
  const managePeople = useAllows("managePeople");
  const manageBilling = useAllows("manageBilling");
  const members = useMembers(organization?.id);
  const billing = useBilling({
    enabled: manageBilling.allowed && organization?.plan === Plans.Team,
  });
  const invitations = useQuery({
    ...invitationsQuery(organization?.id),
    enabled: managePeople.allowed && organization !== undefined,
    select: (all) =>
      all.filter(
        (invitation) =>
          invitation.status === "pending" && new Date(invitation.expiresAt) > new Date(),
      ),
  });
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<{ userId: UserId; name: string } | null>(null);
  const [revoking, setRevoking] = useState<{ id: string; email: string } | null>(null);
  const changeRole = useMutation({
    mutationFn: (roleChange: { memberId: string; role: OrganizationRole }) =>
      authCall(
        authClient.organization.updateMemberRole({
          ...roleChange,
          organizationId: organization?.id,
        }),
      ),
    onSuccess: (_member, roleChange) =>
      captureAnalyticsEvent("member role changed", { role: roleChange.role }),
    onError: (error) => toast.error(`Couldn't change the role: ${errorMessage(error)}`),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: membersQuery(organization?.id).queryKey }),
  });
  const seatNote = seatNoteOf(
    (members.data?.members.length ?? 0) + (invitations.data?.length ?? 0),
    billing.data?.subscription?.seats ?? null,
  );
  const roles = assignableRoles(role ?? "member");
  // Who manages people has a ⋯ on every row but their own: the role keeps its place beside it.
  let roleColumn: "default" | "wide" = "default";
  if (managePeople.allowed) roleColumn = "wide";
  let footnote = managePeople.whoMay;
  if (managePeople.allowed) footnote = seatNote ?? "";
  return (
    <Section>
      <SectionHeader title="People" hideTitle />
      {managePeople.allowed && (
        <HeaderActions>
          <Button onClick={() => setInviting(true)}>
            <PlusIcon aria-hidden="true" />
            Invite
          </Button>
        </HeaderActions>
      )}
      <Tray aria-label="People">
        {members.isPending && (
          <SkeletonRows>
            <Initial name="S" shape="round" />
            <TrayRowText title="Sam Lee" detail="sam@acme.dev" className="flex-1" />
          </SkeletonRows>
        )}
        {members.isError && (
          <RowMessage alert title="Couldn't load people" detail={errorMessage(members.error)}>
            <RetryButton onRetry={() => members.refetch()} />
          </RowMessage>
        )}
        {members.data?.members.map((member) => {
          const you = member.userId === currentAccount.data?.user.id;
          return (
            <TrayRow key={member.id}>
              <Initial name={member.user.name} shape="round" />
              <TrayRowText className="flex-1">
                <TrayRowTitle>
                  <>
                    {member.user.name}
                    {you && <Text variant="aside"> (you)</Text>}
                  </>
                </TrayRowTitle>
                <TrayRowDetail>{member.user.email}</TrayRowDetail>
              </TrayRowText>
              <TrayRowState size={roleColumn}>
                <RoleSelect
                  name={member.user.name}
                  role={member.role}
                  roles={roles}
                  editable={
                    managePeople.allowed && !you && roles.some((each) => each === member.role)
                  }
                  onChange={(next) => changeRole.mutate({ memberId: member.id, role: next })}
                />
                {managePeople.allowed && !you && (
                  <RowMenu label={member.user.name}>
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => {
                        const { userId } = member;
                        if (isUserId(userId)) setRemoving({ userId, name: member.user.name });
                      }}
                    >
                      <UserMinusIcon aria-hidden="true" />
                      Remove
                    </DropdownMenuItem>
                  </RowMenu>
                )}
              </TrayRowState>
            </TrayRow>
          );
        })}
        {invitations.data?.map((invitation) => (
          <TrayRow key={invitation.id}>
            <Initial name={invitation.email} shape="round" dashed />
            <TrayRowText title={invitation.email} detail="Invited" className="flex-1" />
            <TrayRowState size={roleColumn}>
              <RoleSelect
                name={invitation.email}
                role={invitation.role ?? ""}
                roles={roles}
                editable={false}
                onChange={() => undefined}
              />
              <RowMenu label={invitation.email}>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setRevoking({ id: invitation.id, email: invitation.email })}
                >
                  <Trash2Icon aria-hidden="true" />
                  Revoke
                </DropdownMenuItem>
              </RowMenu>
            </TrayRowState>
          </TrayRow>
        ))}
        {footnote !== "" && (
          <TrayFooter>
            <TrayFooterText>
              <span className="tabular-nums">{footnote}</span>
            </TrayFooterText>
          </TrayFooter>
        )}
      </Tray>
      {organization !== undefined && role !== undefined && (
        <InviteDialog
          open={inviting}
          onOpenChange={setInviting}
          organizationId={organization.id}
          organizationName={organization.name}
          currentRole={role}
          seatNote={seatNote}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Remove ${removing?.name ?? "them"}?`}
        description="They lose access right away, and the sandboxes and agent accounts they added here are deleted."
        confirmLabel="Remove"
        onConfirm={async () => {
          if (removing === null) return;
          if (organization === undefined) return;
          const { userId } = removing;
          await runApi((client) =>
            client.organization.removeMember({
              params: { organizationId: organization.id, userId },
            }),
          );
          captureAnalyticsEvent("member removed");
          await queryClient.invalidateQueries({
            queryKey: membersQuery(organization?.id).queryKey,
          });
          // A team pays per seat.
          await queryClient.invalidateQueries({ queryKey: billingQuery.queryKey });
        }}
      />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={`Revoke ${revoking?.email ?? "the invitation"}?`}
        description="Its link stops working."
        confirmLabel="Revoke"
        onConfirm={async () => {
          if (revoking === null) return;
          await authCall(authClient.organization.cancelInvitation({ invitationId: revoking.id }));
          captureAnalyticsEvent("invitation revoked");
          await queryClient.invalidateQueries({
            queryKey: invitationsQuery(organization?.id).queryKey,
          });
        }}
      />
    </Section>
  );
}
