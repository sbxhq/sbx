import { isTransientSandboxState, type SandboxStatus, SandboxStatuses } from "@sbx/contract";
import { Badge } from "@sbx/ui/components/badge";
import { Spinner } from "@sbx/ui/components/spinner";

/** Nothing checks the app inside a VM yet, so a VM whose app is starting reads as running. */
const LABELS: { readonly [Status in SandboxStatus]: string } = {
  [SandboxStatuses.Creating]: "Creating",
  [SandboxStatuses.Starting]: "Running",
  [SandboxStatuses.Ready]: "Ready",
  [SandboxStatuses.Unverified]: "Running",
  // The VM still runs, which a bare "failed" would hide.
  [SandboxStatuses.ApplicationStopped]: "Running, app stopped",
  [SandboxStatuses.ApplicationFailed]: "Running, app failed",
  [SandboxStatuses.Restarting]: "Restarting",
  [SandboxStatuses.Updating]: "Updating",
  [SandboxStatuses.Pausing]: "Pausing",
  [SandboxStatuses.Paused]: "Paused",
  [SandboxStatuses.Resuming]: "Resuming",
  [SandboxStatuses.Failed]: "Failed",
  [SandboxStatuses.Deleting]: "Deleting",
};

const variantOf = (sandboxStatus: SandboxStatus) => {
  switch (sandboxStatus) {
    case SandboxStatuses.Failed:
    case SandboxStatuses.ApplicationFailed:
      return "destructive";
    case SandboxStatuses.Ready:
      return "default";
    case SandboxStatuses.Paused:
      return "secondary";
    case SandboxStatuses.Creating:
    case SandboxStatuses.Starting:
    case SandboxStatuses.Unverified:
    case SandboxStatuses.ApplicationStopped:
    case SandboxStatuses.Restarting:
    case SandboxStatuses.Updating:
    case SandboxStatuses.Pausing:
    case SandboxStatuses.Resuming:
    case SandboxStatuses.Deleting:
      return "outline";
  }
};

export function SandboxStatusBadge(props: { status: SandboxStatus }) {
  return (
    <Badge variant={variantOf(props.status)}>
      {isTransientSandboxState(props.status) && <Spinner />}
      {LABELS[props.status]}
    </Badge>
  );
}
