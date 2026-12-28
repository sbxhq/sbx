import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import type { AgentVendorDetails } from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import { useQueryClient } from "@tanstack/react-query";
import * as Redacted from "effect/Redacted";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/run-api.ts";
import { runPending } from "../shared/run-pending.ts";
import { AgentSetupSteps } from "./agent-setup-steps.tsx";
import { agentAccountsQuery } from "./use-agent-accounts.ts";

/** An account at a coding agent, yours or the team's: its key, checked with the vendor before it's saved. */
export function AgentAccountDialog(props: {
  vendor: AgentVendorDetails;
  onOpenChange: (open: boolean) => void;
}) {
  const { vendor } = props;
  const queryClient = useQueryClient();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setError(null);
    const key = value.trim();
    if (key === "") throw new Error(`Paste your ${vendor.keyLabel.toLowerCase()}.`);
    await runApi((client) =>
      client.agent.addAgentAccount({ payload: { vendorId: vendor.id, key: Redacted.make(key) } }),
    );
    captureAnalyticsEvent("coding agent connected", { vendor: vendor.id });
    await queryClient.invalidateQueries({ queryKey: agentAccountsQuery.queryKey });
    props.onOpenChange(false);
  };
  return (
    <Dialog open onOpenChange={props.onOpenChange}>
      <DialogContent size="md">
        <form
          noValidate
          className="grid gap-4"
          onSubmit={runPending(add, (failure) => setError(errorMessage(failure)))}
        >
          <DialogHeader>
            <DialogTitle>Connect {vendor.name}</DialogTitle>
          </DialogHeader>
          <AgentSetupSteps
            vendor={vendor}
            sessionTypes={vendor.sessionTypes}
            value={value}
            onChange={(next) => {
              setValue(next);
              setError(null);
            }}
            error={error}
          />
          <DialogFooter>
            <Button type="submit">
              <BusyLabel>Connect</BusyLabel>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
