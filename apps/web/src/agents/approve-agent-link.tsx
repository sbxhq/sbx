import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { FieldError } from "@sbx/ui/components/field";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheckIcon, CircleSlashIcon } from "lucide-react";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/run-api.ts";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { SignedOutLoading } from "../shared/signed-out-loading.tsx";
import { SignedOutMessage } from "../shared/signed-out-message.tsx";
import { SignedOutIcon } from "../shared/signed-out-icon.tsx";
import { agentAccountsQuery } from "./use-agent-accounts.ts";

const agentLinkQuery = (token: string) =>
  queryOptions({
    queryKey: ["agent-link", token],
    queryFn: ({ signal }) =>
      runApi((client) => client.agent.agentLink({ payload: { token } }), signal),
    retry: false,
  });

/** The link sbx emailed to an agent's email that matched no member: its sessions then run as you. */
export function ApproveAgentLink(props: { token: string }) {
  const { token } = props;
  const queryClient = useQueryClient();
  const agentLink = useQuery(agentLinkQuery(token));
  const linkAgentEmail = useMutation({
    mutationFn: () => runApi((client) => client.agent.linkAgentEmail({ payload: { token } })),
    onSuccess: () => {
      captureAnalyticsEvent("agent email linked");
      return queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey });
    },
  });
  if (linkAgentEmail.isSuccess) {
    return (
      <SignedOutMessage>
        <SignedOutIcon>
          <CircleCheckIcon />
        </SignedOutIcon>
        <SignedOutHeading title="Linked">
          Now send your message in {linkAgentEmail.data.vendorName} again.
        </SignedOutHeading>
      </SignedOutMessage>
    );
  }
  if (agentLink.isPending) return <SignedOutLoading />;
  if (agentLink.isError) {
    return (
      <SignedOutMessage>
        <SignedOutIcon>
          <CircleSlashIcon />
        </SignedOutIcon>
        <SignedOutHeading title={errorMessage(agentLink.error)} />
      </SignedOutMessage>
    );
  }
  const { email, vendorName, organizationName } = agentLink.data;
  return (
    <div className="grid gap-6">
      <SignedOutHeading title={`Link ${email} to your account?`}>
        {vendorName} sessions from this email will run as you in {organizationName}.
      </SignedOutHeading>
      <div className="grid gap-2">
        <BusyButton
          className="w-full"
          onAction={() => linkAgentEmail.mutateAsync().then(() => undefined)}
          onError={() => undefined}
        >
          Link
        </BusyButton>
        <FieldError className="text-center">
          {linkAgentEmail.error !== null && errorMessage(linkAgentEmail.error)}
        </FieldError>
      </div>
    </div>
  );
}
