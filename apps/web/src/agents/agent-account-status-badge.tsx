import { Badge } from "@sbx/ui/components/badge";

import type { AgentAccountStatus } from "./agent-account-status.ts";

export function AgentAccountStatusBadge(props: { readonly status: AgentAccountStatus }) {
  if (props.status.problem !== null) {
    return <Badge variant="destructive">{props.status.label}</Badge>;
  }
  if (props.status.label === "Connected") {
    return <Badge variant="secondary">{props.status.label}</Badge>;
  }
  return <Badge variant="outline">{props.status.label}</Badge>;
}
