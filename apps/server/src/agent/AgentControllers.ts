import type { AgentAccountId } from "@sbx/contract";
import * as Context from "effect/Context";

/**
 * The runtime's hook that starts, restarts or stops an account's controller to match
 * `AgentAccount.controllerToRun`.
 * @effect-leakable-service
 */
export class AgentControllers extends Context.Service<
  AgentControllers,
  { readonly sync: (agentAccountId: AgentAccountId) => Promise<void> }
>()("@sbx/server/agent/AgentControllers") {}
