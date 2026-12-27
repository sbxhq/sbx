import { queryOptions, useQuery } from "@tanstack/react-query";

import { authCall, authClient } from "../account/auth-client.ts";

export const invitationsToMeQuery = queryOptions({
  queryKey: ["user-invitations"],
  queryFn: () => authCall(authClient.organization.listUserInvitations()),
});

export const useInvitationsToMe = () => useQuery(invitationsToMeQuery);
