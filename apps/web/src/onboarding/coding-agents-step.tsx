import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type AgentAccountDetails,
  type AgentSessionType,
  AgentAccountOwners,
  type AgentVendorDetails,
  type RepositoryDetails,
} from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { Tray, TrayRow, TrayRowText } from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { useQueryClient } from "@tanstack/react-query";
import * as Redacted from "effect/Redacted";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { agentAccountStatusOf } from "../agents/agent-account-status-of.ts";
import { AgentSetupSteps } from "../agents/agent-setup-steps.tsx";
import { agentAccountsQuery, useAgentAccounts } from "../agents/use-agent-accounts.ts";
import { useAgentVendors } from "../agents/use-agent-vendors.ts";
import { runApi } from "../shared/run-api.ts";
import { Logo } from "../shared/logo.tsx";
import { runPending } from "../shared/run-pending.ts";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";

/**
 * The optional last step: the coding agents the person may connect, one row each, and the steps of
 * the one they open. Everything at the vendor is one trip, its key and the picked repository's
 * session type together, and the step's one button connects the open one, when pasted, and finishes.
 */
export function CodingAgentsStep(props: {
  repository: RepositoryDetails | undefined;
  finishLabel: string;
  onBack: () => void;
  onFinish: () => void;
}) {
  const agentVendors = useAgentVendors();
  const accounts = useAgentAccounts();
  const manageTeamAgents = useAllows("manageTeamAgents");
  const currentAccount = useCurrentAccount();
  const queryClient = useQueryClient();
  // The team's agents are an admin's to connect; a member sees only their own. Until the role is
  // known nothing shows, so an admin's list never grows under them.
  const pending = agentVendors.isPending || currentAccount.isPending;
  let offeredVendors = (agentVendors.data ?? []).filter(
    (vendor) => vendor.owner === AgentAccountOwners.Member || manageTeamAgents.allowed,
  );
  if (pending) offeredVendors = [];
  const [key, setKey] = useState("");
  // One agent's steps at a time; with only one to offer, it opens by itself.
  const [chosenVendorId, setChosenVendorId] = useState<string | null>(null);
  let openVendorId = chosenVendorId;
  if (offeredVendors.length === 1) openVendorId ??= offeredVendors[0]?.id ?? null;
  const [error, setError] = useState<string | null>(null);
  // Only the open agent's key is connected, so an error is always about the field it shows under.
  const pasted = offeredVendors.find(
    (vendor) =>
      vendor.id === openVendorId &&
      key.trim() !== "" &&
      !accounts.data?.some((account) => account.vendorId === vendor.id),
  );
  const finish = async () => {
    setError(null);
    if (pasted !== undefined) {
      await runApi((client) =>
        client.agent.addAgentAccount({
          payload: { vendorId: pasted.id, key: Redacted.make(key.trim()) },
        }),
      );
      captureAnalyticsEvent("coding agent connected", { vendor: pasted.id });
      await queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey });
    }
    props.onFinish();
  };
  let label = props.finishLabel;
  if (pasted !== undefined) label = "Connect and finish";
  return (
    <form
      noValidate
      className="grid gap-8"
      onSubmit={runPending(finish, (failure) => setError(errorMessage(failure)))}
    >
      {pending && (
        <Tray>
          <SkeletonRows>
            <TrayRowText title="Coding agent" />
          </SkeletonRows>
        </Tray>
      )}
      {offeredVendors.length > 0 && (
        <Tray aria-label="Coding agents">
          {offeredVendors.map((vendor) => (
            <VendorChoice
              key={vendor.id}
              vendor={vendor}
              account={accounts.data?.find((each) => each.vendorId === vendor.id) ?? null}
              repository={props.repository}
              open={vendor.id === openVendorId}
              onOpen={() => {
                setChosenVendorId(vendor.id);
                setKey("");
                setError(null);
              }}
              value={key}
              onChange={(value) => {
                setKey(value);
                setError(null);
              }}
              error={error}
            />
          ))}
        </Tray>
      )}
      <div className="flex items-center justify-between gap-3">
        <Button type="button" variant="outline" onClick={props.onBack}>
          Back
        </Button>
        <Button type="submit">
          <BusyLabel>{label}</BusyLabel>
        </Button>
      </div>
    </form>
  );
}

function VendorChoice(props: {
  vendor: AgentVendorDetails;
  account: AgentAccountDetails | null;
  repository: RepositoryDetails | undefined;
  open: boolean;
  onOpen: () => void;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
}) {
  const { vendor, account } = props;
  const status = agentAccountStatusOf(vendor, account);
  // Only the picked repository's session type: the rest are in the settings.
  let sessionTypes: ReadonlyArray<AgentSessionType> = vendor.sessionTypes.filter(
    (each) => each.repositoryId === props.repository?.id,
  );
  if (props.repository === undefined) sessionTypes = vendor.sessionTypes;
  return (
    <TrayRow variant="panel">
      <Text variant="title" render={<div />} className="flex min-h-8 items-center gap-2">
        <Logo id={vendor.id} inline />
        <span className="flex-1">{vendor.name}</span>
        {account !== null && <StatusDot tone={status.tone} />}
        {account !== null && (
          <Text variant="aside" size="sm">
            {status.state}
          </Text>
        )}
        {account === null && !props.open && (
          <Button type="button" variant="outline" size="sm" onClick={props.onOpen}>
            Set up
          </Button>
        )}
      </Text>
      {account !== null && status.detail !== null && (
        <Text render={<p />} className="text-pretty">
          {status.detail}
        </Text>
      )}
      {account === null && props.open && (
        <AgentSetupSteps
          vendor={vendor}
          sessionTypes={sessionTypes}
          value={props.value}
          onChange={props.onChange}
          error={props.error}
        />
      )}
    </TrayRow>
  );
}
