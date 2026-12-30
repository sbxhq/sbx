import { isTransientSandboxState, type SandboxDetails, SandboxStatuses } from "@sbx/contract";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { Text } from "@sbx/ui/components/text";

import { sandboxStatusOf } from "../sandboxes/sandbox-status-of.ts";
import { useSandboxProcesses } from "../sandboxes/use-sandbox-processes.ts";
import { useSandboxHistory } from "../sandboxes/use-sandbox.ts";
import { duration } from "../shared/relative-time.ts";
import { useNow } from "../shared/use-now.ts";

/**
 * What a sandbox that isn't up yet is doing, and for how long: a large repository takes minutes, and
 * a bare "Starting" reads as stuck.
 */
export function StartingSandbox(props: { sandbox: SandboxDetails }) {
  const { sandbox } = props;
  const now = useNow(true);
  const history = useSandboxHistory(sandbox.id, isTransientSandboxState(sandbox.state));
  const processes = useSandboxProcesses(sandbox.id, sandbox.state);
  // The operation it is in now, so a restart counts from the restart.
  const startedAt = history.data?.findLast(
    (entry) => entry.toState !== null && isTransientSandboxState(entry.toState),
  )?.createdAt;
  let message = sandboxStatusOf(sandbox, now).label;
  if (sandbox.status === SandboxStatuses.Creating) message = "Preparing the machine";
  if (sandbox.status === SandboxStatuses.Starting) {
    message = "Setting up your app";
    // The processes start once the recipe's setup is through.
    if ((processes.data?.length ?? 0) > 0) message = "Waiting for your app to answer";
  }
  return (
    <div className="flex items-center gap-2">
      <StatusDot tone="progress" />
      <Text role="status">{message}</Text>
      {startedAt !== undefined && (
        <Text variant="aside" size="sm" className="tabular-nums">
          {duration(startedAt, now)}
        </Text>
      )}
    </div>
  );
}
