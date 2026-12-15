import { Badge } from "@sbx/ui/components/badge";

import type { ServiceAccountStatus } from "./service-account-status.ts";

export function ServiceAccountStatusBadge(props: { readonly status: ServiceAccountStatus }) {
  if (props.status.problem !== null) {
    return <Badge variant="destructive">{props.status.label}</Badge>;
  }
  if (props.status.label === "Not added") {
    return <Badge variant="outline">{props.status.label}</Badge>;
  }
  return <Badge variant="secondary">{props.status.label}</Badge>;
}
