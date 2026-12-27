import type { AgentLinkId } from "@sbx/contract";
import { DropdownMenuItem } from "@sbx/ui/components/dropdown-menu";
import { Tray, TrayRow, TrayRowMark, TrayRowState, TrayRowText } from "@sbx/ui/components/tray";
import { useQueryClient } from "@tanstack/react-query";
import { UnlinkIcon } from "lucide-react";
import { useState } from "react";

import { Logo } from "../shared/logo.tsx";
import { runApi } from "../shared/run-api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { RowMenu } from "../shared/row-menu.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { agentAccountsQuery, useAgentAccounts } from "./use-agent-accounts.ts";

/**
 * Your other emails at coding agents whose sessions run as you in this team, linked from the email
 * sbx sent them; only you see them. Hidden while there are none.
 */
export function LinkedEmailsSection() {
  const queryClient = useQueryClient();
  const accounts = useAgentAccounts();
  const [unlinking, setUnlinking] = useState<{ id: AgentLinkId; email: string } | null>(null);
  const linkedEmails = (accounts.data ?? []).flatMap((account) =>
    account.linkedEmails.map((linkedEmail) => ({ ...linkedEmail, account })),
  );
  if (linkedEmails.length === 0) return null;
  return (
    <Section>
      <SectionHeader title="Linked emails" />
      <Tray aria-label="Linked emails">
        {linkedEmails.map((linkedEmail) => (
          <TrayRow key={linkedEmail.id}>
            <TrayRowMark>
              <Logo id={linkedEmail.account.vendorId} />
            </TrayRowMark>
            <TrayRowText title={linkedEmail.email} className="flex-1" />
            <TrayRowState>{linkedEmail.account.vendorName}</TrayRowState>
            <RowMenu label={linkedEmail.email}>
              <DropdownMenuItem variant="destructive" onClick={() => setUnlinking(linkedEmail)}>
                <UnlinkIcon aria-hidden="true" />
                Unlink
              </DropdownMenuItem>
            </RowMenu>
          </TrayRow>
        ))}
      </Tray>
      <ConfirmDialog
        open={unlinking !== null}
        onOpenChange={(open) => {
          if (!open) setUnlinking(null);
        }}
        title={`Unlink ${unlinking?.email ?? ""}?`}
        confirmLabel="Unlink"
        onConfirm={async () => {
          if (unlinking === null) return;
          await runApi((client) =>
            client.agent.unlinkAgentEmail({ params: { agentLinkId: unlinking.id } }),
          );
          await queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey });
        }}
      />
    </Section>
  );
}
