import type { AgentAccountDetails, AgentVendorDetails } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Spinner } from "@sbx/ui/components/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@sbx/ui/components/table";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { AddAgentAccountDialog } from "./add-agent-account-dialog.tsx";
import { agentAccountStatusOf } from "./agent-account-status.ts";
import { AgentAccountStatusBadge } from "./agent-account-status-badge.tsx";
import { AgentSessionTypes } from "./agent-session-types.tsx";
import { useAgentAccounts } from "./use-agent-accounts.ts";
import { useAgentVendors } from "./use-agent-vendors.ts";

export function CodingAgentsSection() {
  const agentVendors = useAgentVendors();
  const agentAccounts = useAgentAccounts();
  const queryClient = useQueryClient();
  const [addingVendor, setAddingVendor] = useState<AgentVendorDetails | null>(null);
  // Kept after the confirmation closes, so its text doesn't change while it animates out.
  const [removingAccount, setRemovingAccount] = useState<AgentAccountDetails | null>(null);
  const [confirmingRemoval, setConfirmingRemoval] = useState(false);

  const removeAgentAccount = useMutation({
    mutationFn: (removedAgentAccountDetails: AgentAccountDetails) =>
      runApi((client) =>
        client.agent.removeAgentAccount({
          params: { agentAccountId: removedAgentAccountDetails.id },
        }),
      ),
    onSuccess: (_, removedAgentAccountDetails) =>
      toast.success(`${removedAgentAccountDetails.vendorName} removed`),
    onError: (error) => toast.error(`Could not remove: ${errorMessage(error)}`),
    onSettled: () => {
      setConfirmingRemoval(false);
      return queryClient.invalidateQueries({ queryKey: ["agent-accounts"] });
    },
  });

  if (agentVendors.isPending || agentAccounts.isPending) return <Spinner />;
  if (agentVendors.isError) return <LoadFailure error={agentVendors.error} />;
  if (agentAccounts.isError) return <LoadFailure error={agentAccounts.error} />;
  const accountOf = (agentVendorDetails: AgentVendorDetails): AgentAccountDetails | null =>
    agentAccounts.data.find((agentAccount) => agentAccount.vendorId === agentVendorDetails.id) ??
    null;
  const removingVendor = agentVendors.data.find(
    (agentVendor) => agentVendor.id === removingAccount?.vendorId,
  );

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Your own accounts at coding agents. sbx keeps each one&apos;s runner connected, so the
        sessions you start in the agent run in sandboxes, as you. Only you see your accounts.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Agent</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {agentVendors.data.map((agentVendor) => {
            const agentAccount = accountOf(agentVendor);
            return (
              <TableRow key={agentVendor.id}>
                <TableCell>{agentVendor.name}</TableCell>
                <TableCell>
                  <AgentAccountStatusBadge
                    status={agentAccountStatusOf(agentVendor, agentAccount)}
                  />
                </TableCell>
                <TableCell className="text-right">
                  {agentAccount === null && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setAddingVendor(agentVendor)}
                    >
                      Add
                    </Button>
                  )}
                  {agentAccount !== null && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setRemovingAccount(agentAccount);
                        setConfirmingRemoval(true);
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {agentVendors.data.map((agentVendor) => (
        <AccountNote
          key={agentVendor.id}
          agentVendor={agentVendor}
          agentAccount={accountOf(agentVendor)}
        />
      ))}
      {agentVendors.data.map((agentVendor) => {
        const agentAccount = accountOf(agentVendor);
        if (agentAccount === null) return null;
        return (
          <AgentSessionTypes
            key={agentVendor.id}
            agentVendor={agentVendor}
            agentAccount={agentAccount}
          />
        );
      })}
      {addingVendor !== null && (
        <AddAgentAccountDialog
          key={addingVendor.id}
          vendor={addingVendor}
          onOpenChange={(open) => {
            if (!open) setAddingVendor(null);
          }}
        />
      )}
      <ConfirmDialog
        open={confirmingRemoval}
        onOpenChange={setConfirmingRemoval}
        title={`Remove ${removingAccount?.vendorName ?? "the account"}?`}
        description={`sbx stops its runner within a minute and forgets your ${removingVendor?.keyLabel.toLowerCase() ?? "key"}. Its sessions can't come to sbx until you add it again.`}
        confirmLabel="Remove"
        pending={removeAgentAccount.isPending}
        onConfirm={() => {
          if (removingAccount !== null) removeAgentAccount.mutate(removingAccount);
        }}
      />
    </div>
  );
}

/** Why an account's runner isn't connected, or that it is starting. */
function AccountNote(props: {
  readonly agentVendor: AgentVendorDetails;
  readonly agentAccount: AgentAccountDetails | null;
}) {
  const status = agentAccountStatusOf(props.agentVendor, props.agentAccount);
  if (status.problem !== null) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{status.problem.title}</AlertTitle>
        <AlertDescription>{status.problem.description}</AlertDescription>
      </Alert>
    );
  }
  if (status.label !== "Starting") return null;
  return (
    <p className="text-sm text-muted-foreground">
      sbx starts {props.agentVendor.name}&apos;s runner within a minute; this page shows when it
      connects.
    </p>
  );
}

function LoadFailure(props: { readonly error: Error }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>Could not load coding agents</AlertTitle>
      <AlertDescription>{errorMessage(props.error)}</AlertDescription>
    </Alert>
  );
}
