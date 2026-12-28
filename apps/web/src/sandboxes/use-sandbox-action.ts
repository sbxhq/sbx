import type { SandboxAction, SandboxDetails, SandboxId } from "@sbx/contract";
import { type AnalyticsEvent, captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { useQueryClient } from "@tanstack/react-query";

import { billingQuery } from "../billing/use-billing.ts";
import { runApi } from "../shared/run-api.ts";
import { showSandbox } from "./show-sandbox.ts";
import { sandboxResourcesQuery } from "./use-sandbox-resources.ts";
import { sandboxesQuery } from "./use-sandboxes.ts";

const runSandboxAction = (sandboxAction: SandboxAction, sandboxId: SandboxId) => {
  const params = { params: { sandboxId } };
  if (sandboxAction === "pause") return runApi((client) => client.sandbox.pause(params));
  if (sandboxAction === "resume") return runApi((client) => client.sandbox.resume(params));
  if (sandboxAction === "restart") return runApi((client) => client.sandbox.restart(params));
  return runApi((client) => client.sandbox.delete(params));
};

const SANDBOX_ACTION_EVENTS: Record<SandboxAction, AnalyticsEvent> = {
  pause: "sandbox paused",
  resume: "sandbox resumed",
  restart: "sandbox restarted",
  delete: "sandbox deleted",
};

/**
 * Runs a pause, resume, restart or delete and shows the sandbox sbx answers with at once, on its page
 * and in the list; the list, its services and the plan's usage are read again in the background.
 */
export const useSandboxAction = (sandboxDetails: SandboxDetails) => {
  const queryClient = useQueryClient();
  return async (sandboxAction: SandboxAction) => {
    showSandbox(queryClient, await runSandboxAction(sandboxAction, sandboxDetails.id));
    captureAnalyticsEvent(SANDBOX_ACTION_EVENTS[sandboxAction]);
    void queryClient.invalidateQueries({ queryKey: sandboxesQuery.queryKey, exact: true });
    // A restart or a delete plans its services again.
    void queryClient.invalidateQueries({
      queryKey: sandboxResourcesQuery(sandboxDetails.id).queryKey,
    });
    // The plan's usage counts running sandboxes.
    void queryClient.invalidateQueries({ queryKey: billingQuery.queryKey });
  };
};
