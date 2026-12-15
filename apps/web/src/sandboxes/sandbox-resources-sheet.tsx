import {
  type SandboxId,
  type ServiceResourceDetails,
  type ServiceResourceStatus,
  ServiceResourceStatuses,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Badge } from "@sbx/ui/components/badge";
import { Button } from "@sbx/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@sbx/ui/components/sheet";
import { Spinner } from "@sbx/ui/components/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@sbx/ui/components/table";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DatabaseIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { useSandboxResources } from "./use-sandbox-resources.ts";

const STATUS_LABELS: { readonly [Status in ServiceResourceStatus]: string } = {
  creating: "Making",
  ready: "Ready",
  failed: "Failed",
  detached: "Detached",
  deleting: "Deleting",
};

function ResourceStatusBadge(props: { readonly status: ServiceResourceStatus }) {
  const label = STATUS_LABELS[props.status];
  if (props.status === ServiceResourceStatuses.Failed) {
    return <Badge variant="destructive">{label}</Badge>;
  }
  if (props.status === ServiceResourceStatuses.Ready) {
    return <Badge variant="secondary">{label}</Badge>;
  }
  return <Badge variant="outline">{label}</Badge>;
}

interface PendingChange {
  readonly resource: ServiceResourceDetails;
  readonly change: "delete" | "reset";
}

const confirmationOf = ({ resource, change }: PendingChange) => {
  if (change === "reset") {
    return {
      title: `Reset services.${resource.name}?`,
      description: `The data in this ${resource.serviceName} resource goes: sbx deletes it and makes a new one from the recipe as it is now. Restart the sandbox so the app uses the new one.`,
      confirmLabel: "Reset",
    };
  }
  if (resource.status === ServiceResourceStatuses.Detached) {
    return {
      title: `Delete services.${resource.name}?`,
      description: `The recipe no longer names this ${resource.serviceName} resource, so the app doesn't use it; it is kept, and costs what ${resource.serviceName} charges for it, until it is deleted. Its data goes.`,
      confirmLabel: "Delete",
    };
  }
  return {
    title: `Delete services.${resource.name}?`,
    description: `The data in this ${resource.serviceName} resource goes, and the app loses it. A restart makes a new one while the recipe names it.`,
    confirmLabel: "Delete",
  };
};

/** A sandbox's resources at outside services, with what they hand the app, deleted or reset here. */
export function SandboxResourcesSheet(props: {
  readonly sandboxId: SandboxId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const sandboxResources = useSandboxResources(props.sandboxId);
  const [pendingChange, setPendingChange] = useState<PendingChange | null>(null);
  const changeResource = useMutation({
    mutationFn: ({ resource, change }: PendingChange) => {
      const params = { params: { sandboxId: props.sandboxId, serviceResourceId: resource.id } };
      if (change === "reset") return runApi((client) => client.serviceResource.reset(params));
      return runApi((client) => client.serviceResource.remove(params));
    },
    onSuccess: () => setPendingChange(null),
    onError: (error) => toast.error(errorMessage(error)),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["sandboxes", props.sandboxId, "resources"] }),
  });

  let content = <Spinner />;
  if (sandboxResources.isError) {
    content = (
      <Alert variant="destructive">
        <AlertTitle>Could not load the resources</AlertTitle>
        <AlertDescription>{errorMessage(sandboxResources.error)}</AlertDescription>
      </Alert>
    );
  }
  if (sandboxResources.isSuccess && sandboxResources.data.length === 0) {
    content = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <DatabaseIcon />
          </EmptyMedia>
          <EmptyTitle>No resources</EmptyTitle>
          <EmptyDescription>
            Name a service under services: in the recipe, and each sandbox gets its own resource.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  if (sandboxResources.isSuccess && sandboxResources.data.length > 0) {
    content = (
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Resource</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sandboxResources.data.map((resource) => (
            <ResourceRow
              key={resource.id}
              resource={resource}
              onChange={(change) => setPendingChange({ resource, change })}
            />
          ))}
        </TableBody>
      </Table>
    );
  }

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent className="data-[side=right]:sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>Resources</SheetTitle>
          <SheetDescription>
            The resources sbx made for {props.sandboxId}. They stay until you delete them or the
            sandbox; secret outputs, such as passwords, are never shown.
          </SheetDescription>
        </SheetHeader>
        <div className="overflow-y-auto px-4">{content}</div>
        {pendingChange !== null && (
          <ConfirmDialog
            open
            onOpenChange={(open) => {
              if (!open) setPendingChange(null);
            }}
            {...confirmationOf(pendingChange)}
            pending={changeResource.isPending}
            onConfirm={() => changeResource.mutate(pendingChange)}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function ResourceRow(props: {
  readonly resource: ServiceResourceDetails;
  readonly onChange: (change: "delete" | "reset") => void;
}) {
  const { resource } = props;
  const idle =
    resource.status !== ServiceResourceStatuses.Creating &&
    resource.status !== ServiceResourceStatuses.Deleting;
  const attached = idle && resource.status !== ServiceResourceStatuses.Detached;
  return (
    <TableRow>
      <TableCell className="whitespace-normal">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">services.{resource.name}</span>
          <span className="text-muted-foreground">{resource.serviceName}</span>
          <ResourceStatusBadge status={resource.status} />
        </div>
        {resource.error !== null && (
          <p className="mt-1 break-words whitespace-pre-wrap text-muted-foreground">
            {resource.error}
          </p>
        )}
        {Object.keys(resource.outputs).length > 0 && (
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 font-mono text-xs">
            {Object.entries(resource.outputs).map(([output, value]) => (
              <div key={output} className="contents">
                <dt className="text-muted-foreground">{output}</dt>
                <dd className="break-all">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </TableCell>
      <TableCell className="text-right align-top whitespace-nowrap">
        {attached && (
          <Button variant="ghost" size="sm" onClick={() => props.onChange("reset")}>
            Reset
          </Button>
        )}
        {idle && (
          <Button variant="ghost" size="sm" onClick={() => props.onChange("delete")}>
            Delete
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}
