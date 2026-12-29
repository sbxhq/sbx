import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type AgentAccountDetails,
  AgentAccountOwners,
  type AgentVendorDetails,
} from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { DropdownMenuItem } from "@sbx/ui/components/dropdown-menu";
import { StatusDot } from "@sbx/ui/components/status-dot";
import {
  Tray,
  TrayRow,
  TrayRowDetail,
  TrayRowMark,
  TrayRowState,
  TrayRowText,
  TrayRowTitle,
} from "@sbx/ui/components/tray";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { NeedsPaidPlanRow } from "../billing/needs-paid-plan-row.tsx";
import { usePlanIncludes } from "../billing/use-plan-includes.ts";
import { Logo } from "../shared/logo.tsx";
import { runApi } from "../shared/run-api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { CopyButton } from "../shared/copy-button.tsx";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMenu } from "../shared/row-menu.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { AgentAccountDialog } from "./agent-account-dialog.tsx";
import { agentAccountStatusOf } from "./agent-account-status-of.ts";
import { agentAccountsQuery, useAgentAccounts } from "./use-agent-accounts.ts";
import { useAgentVendors } from "./use-agent-vendors.ts";

/**
 * The team's coding agents, which admins connect, then the person's own; then, for each account at
 * a vendor that needs them, the session types to add there.
 */
export function CodingAgentsSection() {
  const vendors = useAgentVendors();
  const accounts = useAgentAccounts();
  const manageTeamAgents = useAllows("manageTeamAgents");
  const [adding, setAdding] = useState<AgentVendorDetails | null>(null);
  const currentAccount = useCurrentAccount();
  const planIncludesAgents = usePlanIncludes("codingAgents");
  // Until the role is known, an admin would see "Admins only" for a moment.
  const pending =
    vendors.isPending ||
    accounts.isPending ||
    currentAccount.isPending ||
    planIncludesAgents === undefined;
  const loadError = vendors.error ?? accounts.error;
  let teamRefusal: string | null = null;
  if (!manageTeamAgents.allowed) teamRefusal = "Admins only";
  const groups = [
    { owner: AgentAccountOwners.Organization, title: "Team agents", refusal: teamRefusal },
    { owner: AgentAccountOwners.Member, title: "Your agents", refusal: null },
  ];
  if (pending || loadError !== null) {
    return (
      <Section>
        <SectionHeader title="Coding agents" hideTitle />
        <Tray aria-label="Coding agents">
          {pending && (
            <SkeletonRows>
              <TrayRowMark>A</TrayRowMark>
              <TrayRowText title="Agent" />
            </SkeletonRows>
          )}
          {!pending && loadError !== null && (
            <RowMessage alert title="Couldn't load coding agents" detail={errorMessage(loadError)}>
              <RetryButton onRetry={() => Promise.all([vendors.refetch(), accounts.refetch()])} />
            </RowMessage>
          )}
        </Tray>
      </Section>
    );
  }
  return (
    <>
      {!planIncludesAgents && (
        <Tray aria-label="Plan">
          <NeedsPaidPlanRow what="Coding agents" />
        </Tray>
      )}
      {groups.map((group) => {
        const groupVendors = (vendors.data ?? []).filter((vendor) => vendor.owner === group.owner);
        if (groupVendors.length === 0) return null;
        return (
          <Section key={group.owner}>
            <SectionHeader title={group.title} />
            <Tray aria-label={group.title}>
              {groupVendors.map((vendor) => (
                <AgentRow
                  key={vendor.id}
                  vendor={vendor}
                  account={accounts.data?.find((each) => each.vendorId === vendor.id) ?? null}
                  refusal={group.refusal}
                  canConnect={planIncludesAgents}
                  onAdd={() => setAdding(vendor)}
                />
              ))}
            </Tray>
          </Section>
        );
      })}
      {(accounts.data ?? []).map((account) => {
        const vendor = vendors.data?.find((each) => each.id === account.vendorId);
        if (vendor === undefined || vendor.sessionTypeStep === null) return null;
        return (
          <Section key={account.id}>
            <SectionHeader
              title={`${account.vendorName} ${(vendor?.sessionTypeLabel ?? "Session types").toLowerCase()}`}
            />
            <Tray aria-label={`${account.vendorName} session types`}>
              {account.sessionTypes.length === 0 && <RowMessage title="None yet" />}
              {account.sessionTypes.map((sessionType) => (
                <TrayRow key={sessionType.name}>
                  <TrayRowText className="flex-1">
                    <TrayRowTitle mono>
                      <code>{sessionType.name}</code>
                    </TrayRowTitle>
                  </TrayRowText>
                  <CopyButton value={sessionType.name} />
                </TrayRow>
              ))}
            </Tray>
          </Section>
        );
      })}
      {adding !== null && (
        <AgentAccountDialog
          key={adding.id}
          vendor={adding}
          onOpenChange={(open) => {
            if (!open) setAdding(null);
          }}
        />
      )}
    </>
  );
}

const deleteTitleOf = (agentAccountDetails: AgentAccountDetails) => {
  if (agentAccountDetails.owner === AgentAccountOwners.Organization) {
    return `Delete the team's ${agentAccountDetails.vendorName} account?`;
  }
  return `Delete your ${agentAccountDetails.vendorName} account?`;
};

function AgentRow(props: {
  vendor: AgentVendorDetails;
  account: AgentAccountDetails | null;
  /** Who may connect or delete it, when the person may not; null when they may. */
  refusal: string | null;
  /** The organization's plan has coding agents. */
  canConnect: boolean;
  onAdd: () => void;
}) {
  const { vendor, account, refusal } = props;
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState(false);
  let status = agentAccountStatusOf(vendor, account);
  // sbx stops its controller, but the account keeps its last key status.
  if (!props.canConnect) status = { tone: "idle", state: "Off", detail: null };
  return (
    <TrayRow>
      <TrayRowMark>
        <Logo id={vendor.id} />
      </TrayRowMark>
      <TrayRowText className="flex-1">
        <TrayRowTitle>
          <span className="flex items-center gap-2">
            {account !== null && <StatusDot tone={status.tone} />}
            {vendor.name}
          </span>
        </TrayRowTitle>
        {status.detail !== undefined && status.detail !== null && (
          <TrayRowDetail>{status.detail}</TrayRowDetail>
        )}
      </TrayRowText>
      {account === null && refusal !== null && <TrayRowState>{refusal}</TrayRowState>}
      {account === null && refusal === null && props.canConnect && (
        <Button variant="outline" onClick={props.onAdd}>
          Connect
        </Button>
      )}
      {account !== null && status.tone !== "success" && <TrayRowState>{status.state}</TrayRowState>}
      {account !== null && refusal === null && (
        <>
          <RowMenu label={vendor.name}>
            <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
              <Trash2Icon aria-hidden="true" />
              Delete
            </DropdownMenuItem>
          </RowMenu>
          <ConfirmDialog
            open={deleting}
            onOpenChange={setDeleting}
            title={deleteTitleOf(account)}
            description="New sessions stop. Running ones finish first."
            confirmLabel="Delete"
            onConfirm={async () => {
              await runApi((client) =>
                client.agent.removeAgentAccount({ params: { agentAccountId: account.id } }),
              );
              captureAnalyticsEvent("coding agent removed", { vendor: account.vendorId });
              await queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey });
            }}
          />
        </>
      )}
    </TrayRow>
  );
}
