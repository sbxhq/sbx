import { SandboxId, TunnelId } from "@sbx/contract";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";

const TunnelClose = Schema.Struct({ sandboxId: SandboxId, tunnelId: TunnelId });

/** Closes an idle sandbox's tunnel, if it is still idle and still that tunnel when the job runs. */
export const TunnelCloseJob = OutboxJob("TunnelClose", TunnelClose);

/** A queue of its own, so a close that keeps failing never holds up the sandbox's operations. */
export const tunnelQueueOf = (sandboxId: SandboxId) => `tunnel:${sandboxId}`;
