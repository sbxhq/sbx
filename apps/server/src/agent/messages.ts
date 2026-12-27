import { AgentAccountId } from "@sbx/contract";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";

export const agentControllerQueueOf = (agentAccountId: AgentAccountId) =>
  `agent-controller:${agentAccountId}`;

export const AgentControllerSync = Schema.Struct({ agentAccountId: AgentAccountId });

export const AgentControllerSyncJob = OutboxJob("AgentControllerSync", AgentControllerSync);
