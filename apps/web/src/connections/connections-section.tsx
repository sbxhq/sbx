import type {
  ConnectionDetails,
  ConnectionId,
  ProviderDetails,
  WebhookDetails,
} from "@sbx/contract";
import { WebhookSetups } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import { Spinner } from "@sbx/ui/components/spinner";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@sbx/ui/components/table";
import { ServerIcon } from "lucide-react";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { AddConnectionMenu } from "./add-connection-menu.tsx";
import { ConnectionDialog } from "./connection-dialog.tsx";
import { ConnectionRow } from "./connection-row.tsx";
import { useConnections } from "./use-connections.ts";
import { useProviders } from "./use-providers.ts";
import { useWebhooks } from "./use-webhooks.ts";

interface OpenConnection {
  readonly provider: ProviderDetails;
  readonly connectionId: ConnectionId | null;
}

/** The organization's connections, in the settings dialog. */
export function ConnectionsSection() {
  const organizationConnections = useConnections();
  const offeredProviders = useProviders();
  const organizationWebhooks = useWebhooks();
  const webhookOf = (connectionId: string) =>
    organizationWebhooks.data?.find((webhook) => webhook.connectionId === connectionId) ?? null;
  // A provider no longer offered still has its connection managed, without a webhook.
  const providerOf = (connectionDetails: ConnectionDetails): ProviderDetails =>
    offeredProviders.data?.find((provider) => provider.id === connectionDetails.providerId) ?? {
      id: connectionDetails.providerId,
      name: connectionDetails.providerName,
      selfHostable: false,
      keyParts: connectionDetails.keyParts,
      webhookSetup: WebhookSetups.Unsupported,
    };

  // Above both menus, so the dialog survives the switch from the empty state to the table that
  // adding the first connection causes.
  const [openConnection, setOpenConnection] = useState<OpenConnection | null>(null);
  const connectionDialog = openConnection !== null && (
    <ConnectionDialog
      key={`${openConnection.provider.id}/${openConnection.connectionId ?? "new"}`}
      provider={openConnection.provider}
      connectionId={openConnection.connectionId}
      onOpenChange={(open) => {
        if (!open) setOpenConnection(null);
      }}
    />
  );
  const addConnection = (providerDetails: ProviderDetails) =>
    setOpenConnection({ provider: providerDetails, connectionId: null });

  if (organizationConnections.isPending) return <Spinner />;
  if (organizationConnections.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load connections</AlertTitle>
        <AlertDescription>{errorMessage(organizationConnections.error)}</AlertDescription>
      </Alert>
    );
  }
  let content = (
    <ConnectionsTable
      organizationConnections={organizationConnections.data}
      webhookOf={webhookOf}
      onAdd={addConnection}
      onManage={(connectionDetails) =>
        setOpenConnection({
          provider: providerOf(connectionDetails),
          connectionId: connectionDetails.id,
        })
      }
    />
  );
  if (organizationConnections.data.length === 0) {
    content = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ServerIcon />
          </EmptyMedia>
          <EmptyTitle>No connections yet</EmptyTitle>
          <EmptyDescription>Connect a provider to run sandboxes.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <AddConnectionMenu onPick={addConnection} />
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <>
      {content}
      {connectionDialog}
    </>
  );
}

function ConnectionsTable(props: {
  readonly organizationConnections: ReadonlyArray<ConnectionDetails>;
  readonly webhookOf: (connectionId: string) => WebhookDetails | null;
  readonly onAdd: (provider: ProviderDetails) => void;
  readonly onManage: (connectionDetails: ConnectionDetails) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-end">
        <AddConnectionMenu onPick={props.onAdd} />
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Provider</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {props.organizationConnections.map((organizationConnection) => (
            <ConnectionRow
              key={organizationConnection.id}
              connection={organizationConnection}
              webhook={props.webhookOf(organizationConnection.id)}
              onManage={() => props.onManage(organizationConnection)}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
