import {
  leaveRefusalOf,
  type OrganizationId,
  type OrganizationRole,
  planRenews,
  roleOf,
  teamDeletionRefusalOf,
} from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Tray, TrayRow, TrayRowText } from "@sbx/ui/components/tray";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { useBilling } from "../billing/use-billing.ts";
import { useMembers } from "../people/use-members.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { errorMessage } from "../account/auth-client.ts";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { runApi } from "../shared/run-api.ts";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { DeleteTeamDialog } from "./delete-team-dialog.tsx";
import { TransferOwnershipDialog } from "./transfer-ownership-dialog.tsx";

/** The day a canceled plan still runs to, which deleting the team cuts short. */
const paidUntilOf = (
  subscription: { status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: Date } | null,
) => {
  if (subscription === null || !subscription.cancelAtPeriodEnd) return null;
  if (subscription.currentPeriodEnd.getTime() <= Date.now()) return null;
  return subscription.currentPeriodEnd;
};

/**
 * The last section of a team's General settings: handing it to another owner, leaving it, and
 * deleting it as its last member. Owners alone see the first and the last. Each says why it can't be done yet, by the
 * rules the server checks again (`leaveRefusalOf`, `teamDeletionRefusalOf`).
 */
export function TeamDangerZone(props: {
  organizationId: OrganizationId;
  name: string;
  role: OrganizationRole;
  userId: string;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const members = useMembers(props.organizationId);
  const billing = useBilling();
  const [leaving, setLeaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [transferring, setTransferring] = useState(false);
  if (members.isError || billing.isError) {
    return (
      <Section>
        <SectionHeader title="Danger zone" />
        <Tray aria-label="Danger zone">
          <RowMessage
            alert
            title="Couldn't load the team's members and plan"
            detail={errorMessage(members.error ?? billing.error ?? new Error("Try again."))}
          >
            <RetryButton onRetry={() => Promise.all([members.refetch(), billing.refetch()])} />
          </RowMessage>
        </Tray>
      </Section>
    );
  }
  if (members.data === undefined || billing.data === undefined) return null;
  const teamExit = {
    personal: false,
    memberRoles: members.data.members.map((member) => roleOf(member.role)),
    role: props.role,
    renewingPlan: planRenews(billing.data.subscription),
  };
  const others = members.data.members
    .filter((member) => member.userId !== props.userId)
    .map((member) => ({ userId: member.userId, name: member.user.name }));
  const owner = props.role === "owner";
  const leaveRefusal = leaveRefusalOf(teamExit);
  const deletionRefusal = teamDeletionRefusalOf(teamExit);
  const leaveTeam = async () => {
    await runApi((client) =>
      client.organization.leaveTeam({ params: { organizationId: props.organizationId } }),
    );
    // Off the team's pages first: cleared while they show, they would ask for it again.
    await navigate({ to: "/" });
    queryClient.clear();
    toast.success(`You left ${props.name}`);
  };
  return (
    <Section>
      <SectionHeader title="Danger zone" />
      <Tray aria-label="Danger zone">
        {owner && others.length > 0 && (
          <TrayRow className="flex-wrap">
            <TrayRowText
              title="Transfer ownership"
              detail="Make another member the owner. You stay on as an admin."
              className="min-w-48 flex-1"
            />
            <Button variant="outline" onClick={() => setTransferring(true)}>
              Transfer
            </Button>
          </TrayRow>
        )}
        <TrayRow className="flex-wrap">
          <TrayRowText
            title="Leave team"
            detail={leaveRefusal ?? "The sandboxes you created in it are deleted."}
            className="min-w-48 flex-1"
          />
          <Button
            variant="outline"
            disabled={leaveRefusal !== null}
            onClick={() => setLeaving(true)}
          >
            Leave team
          </Button>
        </TrayRow>
        {owner && (
          <TrayRow className="flex-wrap">
            <TrayRowText
              title="Delete team"
              detail={
                deletionRefusal ??
                "Its sandboxes, repositories, connections and secrets go for good."
              }
              className="min-w-48 flex-1"
            />
            <Button
              variant="destructive"
              disabled={deletionRefusal !== null}
              onClick={() => setDeleting(true)}
            >
              Delete team
            </Button>
          </TrayRow>
        )}
      </Tray>
      <TransferOwnershipDialog
        open={transferring}
        onOpenChange={setTransferring}
        organizationId={props.organizationId}
        others={others}
      />
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={`Leave ${props.name}?`}
        description="You lose access to its sandboxes and repositories, and the sandboxes you created in it are deleted. An owner can invite you again."
        confirmLabel="Leave team"
        onConfirm={leaveTeam}
      />
      <DeleteTeamDialog
        open={deleting}
        onOpenChange={setDeleting}
        organizationId={props.organizationId}
        name={props.name}
        paidUntil={paidUntilOf(billing.data.subscription)}
      />
    </Section>
  );
}
