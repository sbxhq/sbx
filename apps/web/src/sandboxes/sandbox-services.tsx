import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type SandboxId,
  type ServiceResourceDetails,
  type ServiceResourceStatus,
  ServiceResourceStatuses,
} from "@sbx/contract";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@sbx/ui/components/dropdown-menu";
import { StatusDot } from "@sbx/ui/components/status-dot";
import { Tray, TrayRow, TrayRowDetail, TrayRowText, TrayRowTitle } from "@sbx/ui/components/tray";
import { useQueryClient } from "@tanstack/react-query";
import { RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { runApi } from "../shared/run-api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMenu } from "../shared/row-menu.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { sandboxResourcesQuery, useSandboxResources } from "./use-sandbox-resources.ts";

const STATUS: {
  readonly [Status in ServiceResourceStatus]: {
    label: string;
    tone: "success" | "progress" | "danger" | "idle";
  };
} = {
  creating: { label: "Making", tone: "progress" },
  ready: { label: "Ready", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  detached: { label: "Not used", tone: "idle" },
  deleting: { label: "Deleting", tone: "progress" },
};

type ResourceAction = { resource: ServiceResourceDetails; action: "delete" | "reset" };

const resourceEvent = (action: ResourceAction["action"]) => {
  if (action === "reset") return "service resource reset";
  return "service resource deleted";
};

const confirmationOf = ({ resource, action }: ResourceAction) => {
  if (action === "reset") {
    return {
      title: `Reset ${resource.name}?`,
      description: `Its data goes, and ${resource.serviceName} makes a new one. Restart the sandbox to use it.`,
      confirmLabel: "Reset",
    };
  }
  return {
    title: `Delete ${resource.name}?`,
    description: `Its data on ${resource.serviceName} goes. A restart makes a new one while the recipe asks for it.`,
    confirmLabel: "Delete",
  };
};

/** What sbx made for this sandbox at outside services; each goes with the sandbox. */
export function SandboxServices(props: { sandboxId: SandboxId; canChange: boolean }) {
  const queryClient = useQueryClient();
  const resources = useSandboxResources(props.sandboxId);
  const [changing, setChanging] = useState<ResourceAction | null>(null);
  const [confirming, setConfirming] = useState(false);
  const ask = (resourceAction: ResourceAction) => {
    setChanging(resourceAction);
    setConfirming(true);
  };
  const apply = async ({ resource, action }: ResourceAction) => {
    const params = { params: { sandboxId: props.sandboxId, serviceResourceId: resource.id } };
    if (action === "reset") await runApi((client) => client.serviceResource.reset(params));
    if (action === "delete") await runApi((client) => client.serviceResource.remove(params));
    captureAnalyticsEvent(resourceEvent(action), { service: resource.serviceId });
    await queryClient.invalidateQueries({
      queryKey: sandboxResourcesQuery(props.sandboxId).queryKey,
    });
  };
  return (
    <Section>
      <SectionHeader title="Services" />
      <Tray>
        {resources.isPending && (
          <SkeletonRows>
            <TrayRowText title="database" detail="Service · Ready" />
          </SkeletonRows>
        )}
        {resources.isError && (
          <RowMessage alert title="Couldn't load its services">
            <RetryButton onRetry={() => resources.refetch()} />
          </RowMessage>
        )}
        {resources.data?.length === 0 && <RowMessage title="No services" />}
        {resources.data?.map((resource) => {
          const status = STATUS[resource.status];
          const settled =
            resource.status !== ServiceResourceStatuses.Creating &&
            resource.status !== ServiceResourceStatuses.Deleting;
          const inUse = settled && resource.status !== ServiceResourceStatuses.Detached;
          return (
            <TrayRow key={resource.id}>
              <StatusDot tone={status.tone} />
              <TrayRowText className="flex-1">
                <TrayRowTitle>{resource.name}</TrayRowTitle>
                <TrayRowDetail>
                  <span title={resource.error ?? undefined}>
                    {resource.serviceName} · {status.label}
                  </span>
                </TrayRowDetail>
              </TrayRowText>
              {props.canChange && settled && (
                <RowMenu label={resource.name}>
                  {inUse && (
                    <>
                      <DropdownMenuGroup>
                        <DropdownMenuItem onClick={() => ask({ resource, action: "reset" })}>
                          <RotateCcwIcon aria-hidden="true" />
                          Reset
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => ask({ resource, action: "delete" })}
                  >
                    <Trash2Icon aria-hidden="true" />
                    Delete
                  </DropdownMenuItem>
                </RowMenu>
              )}
            </TrayRow>
          );
        })}
      </Tray>
      {changing !== null && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          {...confirmationOf(changing)}
          onConfirm={() => apply(changing)}
        />
      )}
    </Section>
  );
}
