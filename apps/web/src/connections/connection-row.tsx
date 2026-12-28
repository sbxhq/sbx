import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type ConnectionDetails,
  type ProviderDetails,
  type SandboxDetails,
  type WebhookDetails,
  WebhookSetups,
} from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@sbx/ui/components/dropdown-menu";
import { StatusDot } from "@sbx/ui/components/status-dot";
import {
  TrayRow,
  TrayRowDetail,
  TrayRowMark,
  TrayRowState,
  TrayRowText,
  TrayRowTitle,
} from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PencilIcon, Trash2Icon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { toast } from "sonner";

import { Logo } from "../shared/logo.tsx";
import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/run-api.ts";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { RowMenu } from "../shared/row-menu.tsx";
import { sandboxCountOf } from "../shared/sandbox-count-of.ts";
import { BaseImageDialog } from "./base-image-dialog.tsx";
import { ConnectionDialog, webhookEndpointQuery } from "./connection-dialog.tsx";
import { connectionStatusOf } from "./connection-status.ts";
import { removeWebhookAndWait } from "./remove-webhook-and-wait.ts";
import { connectionsQuery } from "./use-connections.ts";
import { webhooksQuery } from "./use-webhooks.ts";

const sandboxesOf = (sandboxes: ReadonlyArray<SandboxDetails>) => {
  const total = sandboxCountOf(sandboxes.length);
  const running = sandboxes.filter((sandbox) => sandbox.actions.includes("pause")).length;
  if (running === 0) return total;
  return `${total}, ${running} running`;
};

type Opened = "edit" | "log" | "delete" | null;

/**
 * One provider: what runs there, its base image and whether its events arrive. Only a problem
 * gets a word in the state column, with its fix.
 */
export function ConnectionRow(props: {
  connection: ConnectionDetails;
  provider: ProviderDetails;
  webhook: WebhookDetails | null;
  sandboxes: ReadonlyArray<SandboxDetails>;
  canManage: boolean;
}) {
  const { connection, provider, webhook } = props;
  const queryClient = useQueryClient();
  const [opened, setOpened] = useState<Opened>(null);
  const status = connectionStatusOf(connection, webhook);
  // The edit form shows the URL to paste at the provider; fetching it here opens the form ready.
  useQuery({
    ...webhookEndpointQuery(connection.id),
    enabled: props.canManage && provider.webhookSetup === WebhookSetups.Manual,
  });
  const openChange = (nextOpened: Opened) => (open: boolean) => {
    if (open) setOpened(nextOpened);
    else setOpened(null);
  };
  const buildBaseImage = useMutation({
    mutationFn: () =>
      runApi((client) =>
        client.connection.buildBaseImage({ params: { connectionId: connection.id } }),
      ),
    onSuccess: () => captureAnalyticsEvent("base image built", { provider: connection.providerId }),
    onError: (error) => toast.error(`Couldn't start the build: ${errorMessage(error)}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: connectionsQuery.queryKey }),
  });
  let state: React.ReactNode = null;
  if (status.tone !== "success") state = status.state;
  if (props.canManage && status.fix === "replace-key") {
    state = (
      <Button variant="outline" onClick={() => setOpened("edit")}>
        Replace key
      </Button>
    );
  }
  if (props.canManage && status.fix === "webhook") {
    state = (
      <Button variant="outline" onClick={() => setOpened("edit")}>
        Fix webhook
      </Button>
    );
  }
  // The log matters only while a build runs or after one failed, so it is reached from there.
  if (status.fix === "log") {
    state = (
      <Button variant="outline" onClick={() => setOpened("log")}>
        View log
      </Button>
    );
  }
  if (props.canManage && status.fix === "build") {
    state = (
      // buildBaseImage shows its own failure.
      <BusyButton
        variant="outline"
        onAction={() => buildBaseImage.mutateAsync().then(() => undefined)}
        onError={() => undefined}
      >
        Build image
      </BusyButton>
    );
  }
  const inUse = props.sandboxes.length > 0;
  return (
    <TrayRow>
      <TrayRowMark>
        <Logo id={connection.providerId} />
      </TrayRowMark>
      <TrayRowText className="flex-1">
        <TrayRowTitle>
          <span className="flex items-center gap-2">
            <StatusDot tone={status.tone} />
            {connection.providerName}
            <Text variant="aside" className="hidden sm:inline">
              · {sandboxesOf(props.sandboxes)}
            </Text>
          </span>
        </TrayRowTitle>
        {status.detail !== undefined && status.detail !== null && (
          <TrayRowDetail>{status.detail}</TrayRowDetail>
        )}
      </TrayRowText>
      {state !== null && <TrayRowState>{state}</TrayRowState>}
      {props.canManage && (
        <RowMenu label={connection.providerName}>
          <DropdownMenuItem onClick={() => setOpened("edit")}>
            <PencilIcon aria-hidden="true" />
            Edit
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={inUse}
            onClick={() => setOpened("delete")}
          >
            <Trash2Icon aria-hidden="true" />
            <span className="grid">
              Delete
              {inUse && <Text variant="detail">Delete its sandboxes first</Text>}
            </span>
          </DropdownMenuItem>
        </RowMenu>
      )}
      <ConnectionDialog
        key={webhook?.id ?? "none"}
        connection={connection}
        provider={provider}
        webhook={webhook}
        open={opened === "edit"}
        onOpenChange={openChange("edit")}
      />
      <BaseImageDialog
        connection={connection}
        canManage={props.canManage}
        onRebuild={() => buildBaseImage.mutate()}
        open={opened === "log"}
        onOpenChange={openChange("log")}
      />
      <ConfirmDialog
        open={opened === "delete"}
        onOpenChange={openChange("delete")}
        title={`Delete ${connection.providerName}?`}
        description={`Your ${connection.providerName} account isn't touched.`}
        confirmLabel="Delete"
        onConfirm={async () => {
          if (webhook !== null) await removeWebhookAndWait(webhook.id);
          await runApi((client) =>
            client.connection.remove({ params: { connectionId: connection.id } }),
          );
          captureAnalyticsEvent("provider removed", { provider: connection.providerId });
          await queryClient.invalidateQueries({ queryKey: connectionsQuery.queryKey });
          await queryClient.invalidateQueries({ queryKey: webhooksQuery.queryKey });
        }}
      />
    </TrayRow>
  );
}
