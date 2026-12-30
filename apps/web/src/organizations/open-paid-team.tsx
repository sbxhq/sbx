import type { OrganizationId } from "@sbx/contract";
import { Spinner } from "@sbx/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";

import { currentAccountQuery } from "../account/use-current-account.ts";
import { stoppedConfirming } from "../billing/use-billing.ts";
import { POLL_WHILE_CHANGING } from "../shared/polling.ts";
import { RetryButton } from "../shared/retry-button.tsx";
import { SignedOutActions } from "../shared/signed-out-actions.tsx";
import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { SignedOutIcon } from "../shared/signed-out-icon.tsx";
import { SignedOutMessage } from "../shared/signed-out-message.tsx";

/**
 * Opens a team just paid for. sbx creates it from the payment provider's event, which can come
 * after the person is back, so their teams are read until it is among them.
 */
export function OpenPaidTeam(props: { organizationId: OrganizationId }) {
  const currentAccount = useQuery({
    ...currentAccountQuery,
    refetchInterval: (query) => {
      const readAt = Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt);
      if (stoppedConfirming(readAt)) return false;
      return POLL_WHILE_CHANGING;
    },
  });
  const paidTeam = currentAccount.data?.organizations.find(
    (organization) => organization.id === props.organizationId,
  );
  if (paidTeam !== undefined) {
    return <Navigate to="/$slug" params={{ slug: paidTeam.slug }} replace />;
  }
  if (stoppedConfirming(Math.max(currentAccount.dataUpdatedAt, currentAccount.errorUpdatedAt))) {
    return (
      <SignedOutMessage>
        <SignedOutHeading title="Your payment is still processing" />
        <SignedOutActions>
          <RetryButton onRetry={() => currentAccount.refetch()} />
        </SignedOutActions>
      </SignedOutMessage>
    );
  }
  return (
    <SignedOutMessage>
      <SignedOutIcon>
        <Spinner />
      </SignedOutIcon>
      <SignedOutHeading title="Creating your team" />
    </SignedOutMessage>
  );
}
