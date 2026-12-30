import type { OrganizationId } from "@sbx/contract";
import { Spinner } from "@sbx/ui/components/spinner";
import { Text } from "@sbx/ui/components/text";
import { useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import { useEffect } from "react";

import { currentAccountQuery } from "../account/use-current-account.ts";
import { stoppedConfirming } from "../billing/use-billing.ts";
import { POLL_WHILE_CHANGING } from "../shared/polling.ts";
import { RetryButton } from "../shared/retry-button.tsx";
import { NewTeamColumn } from "./new-team-column.tsx";
import { forgetTeamName } from "./kept-team-name.ts";

/** Past what a payment's event usually takes, so the person hears that it isn't stuck. */
const TAKES_LONG_AFTER = 10_000;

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
  const opened = paidTeam !== undefined;
  useEffect(() => {
    if (opened) forgetTeamName();
  }, [opened]);
  if (paidTeam !== undefined) {
    return (
      <NewTeamColumn title="Waiting for your payment">
        <Spinner />
        <Navigate to="/$slug" params={{ slug: paidTeam.slug }} replace />
      </NewTeamColumn>
    );
  }
  const readAt = Math.max(currentAccount.dataUpdatedAt, currentAccount.errorUpdatedAt);
  if (stoppedConfirming(readAt)) {
    return (
      <NewTeamColumn title="Your payment is still processing">
        <div className="flex">
          <RetryButton onRetry={() => currentAccount.refetch()} />
        </div>
      </NewTeamColumn>
    );
  }
  return (
    <NewTeamColumn title="Waiting for your payment">
      <Spinner />
      {readAt - performance.timeOrigin > TAKES_LONG_AFTER && (
        <Text render={<p />}>This is taking a little longer.</Text>
      )}
    </NewTeamColumn>
  );
}
