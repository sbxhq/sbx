import { Badge } from "@sbx/ui/components/badge";

import type { ConnectionStatus } from "./connection-status.ts";

export function ConnectionStatusBadge(props: { status: ConnectionStatus }) {
  if (props.status.problem !== null) {
    return <Badge variant="destructive">{props.status.label}</Badge>;
  }
  if (props.status.outdated === true) {
    return <Badge variant="outline">{props.status.label}</Badge>;
  }
  return <Badge variant="secondary">{props.status.label}</Badge>;
}
