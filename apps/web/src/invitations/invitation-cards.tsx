import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Initial, StripCard } from "@sbx/ui/components/strip";
import { Text } from "@sbx/ui/components/text";
import { OrganizationId } from "@sbx/contract";
import { useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { useEnterOrganization } from "../organizations/use-enter-organization.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { invitationsToMeQuery, useInvitationsToMe } from "./use-invitations-to-me.ts";

type Invitation = { id: string; organizationId: string; organizationName: string };

/**
 * Teams that invited you, as cards at the bottom of the sidebar: they grow into its empty space,
 * so one arriving moves nothing.
 */
export function InvitationCards() {
  const invitations = useInvitationsToMe();
  if (invitations.data === undefined || invitations.data.length === 0) return null;
  return (
    <ul aria-label="Invitations to you" className="grid gap-2">
      {invitations.data.map((invitation) => (
        <InvitationCard key={invitation.id} invitation={invitation} />
      ))}
    </ul>
  );
}

function InvitationCard(props: { invitation: Invitation }) {
  const queryClient = useQueryClient();
  const enterOrganization = useEnterOrganization();
  const [declining, setDeclining] = useState(false);
  const { invitation } = props;
  const join = async () => {
    await authCall(authClient.organization.acceptInvitation({ invitationId: invitation.id }));
    captureAnalyticsEvent("invitation accepted", { from: "sidebar" });
    await enterOrganization(Schema.decodeSync(OrganizationId)(invitation.organizationId));
  };
  return (
    <StripCard render={<li />}>
      <span className="flex min-w-0 items-center gap-2">
        <Initial name={invitation.organizationName} />
        {/* The name truncates on its own line, so "invited you" always shows. */}
        <span className="grid min-w-0">
          <Text variant="title" className="truncate" title={invitation.organizationName}>
            {invitation.organizationName}
          </Text>
          <Text variant="detail">Invited you</Text>
        </span>
      </span>
      <span className="grid grid-cols-2 gap-2">
        <Button size="sm" variant="outline" onClick={() => setDeclining(true)}>
          Decline
        </Button>
        <BusyButton
          size="sm"
          onAction={join}
          onError={(error) => {
            toast.error(`Couldn't join: ${errorMessage(error)}`);
            void queryClient.invalidateQueries({ queryKey: invitationsToMeQuery.queryKey });
          }}
        >
          Join
        </BusyButton>
      </span>
      <ConfirmDialog
        open={declining}
        onOpenChange={setDeclining}
        title={`Decline ${invitation.organizationName}?`}
        description="They can invite you again."
        confirmLabel="Decline"
        onConfirm={async () => {
          await authCall(authClient.organization.rejectInvitation({ invitationId: invitation.id }));
          captureAnalyticsEvent("invitation declined");
          await queryClient.invalidateQueries({ queryKey: invitationsToMeQuery.queryKey });
        }}
      />
    </StripCard>
  );
}
