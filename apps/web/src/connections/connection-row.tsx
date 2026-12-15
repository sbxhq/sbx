import type { ConnectionDetails, WebhookDetails } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { TableCell, TableRow } from "@sbx/ui/components/table";

import { ConnectionStatusBadge } from "./connection-status-badge.tsx";
import { connectionStatusOf } from "./connection-status.ts";

export function ConnectionRow(props: {
  readonly connection: ConnectionDetails;
  readonly webhook: WebhookDetails | null;
  readonly onManage: () => void;
}) {
  return (
    <TableRow>
      <TableCell>{props.connection.providerName}</TableCell>
      <TableCell>
        <ConnectionStatusBadge status={connectionStatusOf(props.connection, props.webhook)} />
      </TableCell>
      <TableCell className="text-right">
        <Button variant="outline" size="sm" onClick={props.onManage}>
          Manage
        </Button>
      </TableCell>
    </TableRow>
  );
}
