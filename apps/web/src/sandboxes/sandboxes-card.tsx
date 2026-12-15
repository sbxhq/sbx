import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@sbx/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import { Spinner } from "@sbx/ui/components/spinner";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@sbx/ui/components/table";
import { Link } from "@tanstack/react-router";
import { BoxIcon } from "lucide-react";

import { errorMessage } from "../account/auth-client.ts";
import { useConnections } from "../connections/use-connections.ts";
import { SettingsSections } from "../settings/settings-search.ts";
import { NewSandboxButton } from "./new-sandbox-button.tsx";
import { SandboxRow } from "./sandbox-row.tsx";
import { useSandboxes } from "./use-sandboxes.ts";

export function SandboxesCard() {
  const sandboxes = useSandboxes();
  const connections = useConnections();
  const noConnection = connections.isSuccess && connections.data.length === 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sandboxes</CardTitle>
        <CardDescription>VMs your organization runs, and what they are doing now.</CardDescription>
        <CardAction>
          <NewSandboxButton />
        </CardAction>
      </CardHeader>
      <CardContent>
        {noConnection && (
          <Alert>
            <AlertTitle>No connection yet</AlertTitle>
            <AlertDescription>
              Sandboxes run on your organization's connections.{" "}
              <Link
                to="."
                search={(previous) => ({ ...previous, settings: SettingsSections.Connections })}
              >
                Add a connection
              </Link>{" "}
              with your provider's API key.
            </AlertDescription>
          </Alert>
        )}
        {sandboxes.isPending && <Spinner />}
        {sandboxes.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not load sandboxes</AlertTitle>
            <AlertDescription>{errorMessage(sandboxes.error)}</AlertDescription>
          </Alert>
        )}
        {sandboxes.isSuccess && sandboxes.data.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BoxIcon />
              </EmptyMedia>
              <EmptyTitle>No sandboxes yet</EmptyTitle>
              <EmptyDescription>
                Start one from a repository: it runs the repository's app from its template.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {sandboxes.isSuccess && sandboxes.data.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Sandbox</TableHead>
                <TableHead>Connection</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sandboxes.data.map((sandbox) => (
                <SandboxRow key={sandbox.id} sandbox={sandbox} />
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
