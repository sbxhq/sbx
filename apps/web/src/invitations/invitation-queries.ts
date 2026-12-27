import type { InvitationId } from "@sbx/contract";
import { queryOptions } from "@tanstack/react-query";

import { authCall, authClient } from "../account/auth-client.ts";
import { runApi } from "../shared/run-api.ts";

/** An invitation to the signed-in person, as Better Auth has it. */
export const invitationQuery = (invitationId: string) =>
  queryOptions({
    queryKey: ["invitation", invitationId],
    queryFn: () => authCall(authClient.organization.getInvitation({ query: { id: invitationId } })),
    retry: false,
  });

/** What a signed-out visitor sees of an invitation: the team, who sent it and to which address. */
export const invitationPreviewQuery = (invitationId: InvitationId) =>
  queryOptions({
    queryKey: ["invitation-preview", invitationId],
    queryFn: ({ signal }) =>
      runApi((client) => client.invitation.preview({ params: { invitationId } }), signal),
    retry: false,
  });
