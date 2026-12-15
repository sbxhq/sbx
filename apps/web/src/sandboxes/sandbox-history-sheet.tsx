import type { ConnectionId, SandboxHistoryEntry, SandboxId } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Badge } from "@sbx/ui/components/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@sbx/ui/components/sheet";
import { Spinner } from "@sbx/ui/components/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@sbx/ui/components/tooltip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@sbx/ui/components/table";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RadioTowerIcon } from "lucide-react";

import { errorMessage } from "../account/auth-client.ts";
import { connectionStatusOf } from "../connections/connection-status.ts";
import { useConnections } from "../connections/use-connections.ts";
import { useWebhooks } from "../connections/use-webhooks.ts";
import { SettingsSections } from "../settings/settings-search.ts";
import { runApi } from "../shared/api.ts";

function ChangedBy(props: { entry: SandboxHistoryEntry }) {
  if (props.entry.providerEventId !== null) {
    return (
      <Tooltip>
        <TooltipTrigger render={<Badge variant="outline" />} tabIndex={0}>
          <RadioTowerIcon />
          Provider
        </TooltipTrigger>
        <TooltipContent>
          The provider's event {props.entry.providerEventId} said the VM changed; sbx read it and
          recorded this.
        </TooltipContent>
      </Tooltip>
    );
  }
  if (props.entry.actorUserId !== null) return "a person";
  return "sbx";
}

/** A refused delivery can't be tied to a sandbox, so the sheet shows its connection's problem. */
function ConnectionProblem(props: { connectionId: ConnectionId; onOpenSettings: () => void }) {
  const connections = useConnections();
  const webhooks = useWebhooks();
  const sandboxConnection = connections.data?.find(
    (candidate) => candidate.id === props.connectionId,
  );
  if (sandboxConnection === undefined || !webhooks.isSuccess) return null;
  const connectionWebhook =
    webhooks.data.find((candidate) => candidate.connectionId === props.connectionId) ?? null;
  const connectionStatus = connectionStatusOf(sandboxConnection, connectionWebhook);
  if (connectionStatus.problem === null) return null;
  return (
    <Alert variant="destructive" className="mb-4">
      <AlertTitle>
        {sandboxConnection.providerName} connection: {connectionStatus.label}
      </AlertTitle>
      <AlertDescription>
        {connectionStatus.problem}{" "}
        <Link
          to="."
          search={(previous) => ({ ...previous, settings: SettingsSections.Connections })}
          onClick={props.onOpenSettings}
        >
          Open Connections
        </Link>
      </AlertDescription>
    </Alert>
  );
}

export function SandboxHistorySheet(props: {
  sandboxId: SandboxId;
  connectionId: ConnectionId;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const sandboxHistory = useQuery({
    queryKey: ["sandboxes", props.sandboxId, "history"],
    queryFn: ({ signal }) =>
      runApi(
        (client) => client.sandbox.history({ params: { sandboxId: props.sandboxId } }),
        signal,
      ),
    enabled: props.open,
    // While open, so a change the provider's event caused appears in it.
    refetchInterval: 5000,
  });

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent className="data-[side=right]:sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>History</SheetTitle>
          <SheetDescription>Every change to {props.sandboxId}, oldest first.</SheetDescription>
        </SheetHeader>
        <div className="overflow-y-auto px-4">
          <ConnectionProblem
            connectionId={props.connectionId}
            onOpenSettings={() => props.onOpenChange(false)}
          />
          {sandboxHistory.isPending && <Spinner />}
          {sandboxHistory.isError && (
            <Alert variant="destructive">
              <AlertTitle>Could not load the history</AlertTitle>
              <AlertDescription>{errorMessage(sandboxHistory.error)}</AlertDescription>
            </Alert>
          )}
          {sandboxHistory.isSuccess && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead>By</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sandboxHistory.data.map((sandboxEvent) => (
                  <TableRow key={sandboxEvent.revision}>
                    <TableCell>
                      {sandboxEvent.createdAt.toLocaleString(undefined, {
                        dateStyle: "short",
                        timeStyle: "medium",
                      })}
                    </TableCell>
                    <TableCell>
                      {sandboxEvent.type}
                      {sandboxEvent.detail !== null && (
                        <div className="break-all whitespace-normal text-muted-foreground">
                          {sandboxEvent.detail}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>{sandboxEvent.toState ?? "removed"}</TableCell>
                    <TableCell>
                      <ChangedBy entry={sandboxEvent} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
