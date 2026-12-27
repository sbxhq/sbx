import { type ConnectionDetails, type ProviderDetails, WebhookSetups } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Tray, TrayRow, TrayRowMark, TrayRowText } from "@sbx/ui/components/tray";
import { useState } from "react";

import { useAllows } from "../account/use-allows.ts";
import { Cleanups } from "../dead-letters/cleanups.tsx";
import { useCleanupsLeftBehind } from "../dead-letters/use-cleanups-left-behind.ts";
import { useSandboxes } from "../sandboxes/use-sandboxes.ts";
import { Logo } from "../shared/logo.tsx";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { ConnectionKeyDialog } from "./connection-key-dialog.tsx";
import { ConnectionRow } from "./connection-row.tsx";
import { useConnections } from "./use-connections.ts";
import { useProviders } from "./use-providers.ts";
import { useWebhooks } from "./use-webhooks.ts";

/** Where the team's sandboxes run, each with its own key and base image. */
export function ProvidersSection() {
  const connections = useConnections();
  const providers = useProviders();
  const webhooks = useWebhooks();
  const sandboxes = useSandboxes();
  const manage = useAllows("manageConnections");
  const leftBehind = useCleanupsLeftBehind("Connection");
  const [connecting, setConnecting] = useState<ProviderDetails | null>(null);
  const unconnected = (providers.data ?? []).filter(
    (provider) => !(connections.data ?? []).some((each) => each.providerId === provider.id),
  );
  // A provider sbx no longer offers keeps its connection, without events.
  const providerOf = (connectionDetails: ConnectionDetails): ProviderDetails =>
    providers.data?.find((provider) => provider.id === connectionDetails.providerId) ?? {
      id: connectionDetails.providerId,
      name: connectionDetails.providerName,
      selfHostable: false,
      keyParts: connectionDetails.keyParts,
      keyGuideUrl: null,
      webhookSetup: WebhookSetups.Unsupported,
      connectionSettings: connectionDetails.connectionSettings,
    };
  // The providers sbx offers are a short, fixed list, so each one not yet connected is a row with
  // its own Connect, as on Services; a header button is for lists that grow without end.
  return (
    <>
      <Section>
        <SectionHeader title="Providers" hideTitle />
        <Tray aria-label="Providers">
          {connections.isPending && (
            <SkeletonRows>
              <TrayRowMark>E</TrayRowMark>
              <TrayRowText title="Provider · No sandboxes" />
            </SkeletonRows>
          )}
          {connections.isError && (
            <RowMessage alert title="Couldn't load providers">
              <RetryButton onRetry={() => connections.refetch()} />
            </RowMessage>
          )}
          {connections.data?.length === 0 && providers.data?.length === 0 && (
            <RowMessage title="No providers yet" />
          )}
          {connections.data?.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              provider={providerOf(connection)}
              webhook={webhooks.data?.find((each) => each.connectionId === connection.id) ?? null}
              sandboxes={(sandboxes.data ?? []).filter(
                (sandbox) => sandbox.connectionId === connection.id,
              )}
              canManage={manage.allowed}
            />
          ))}
          {connections.data !== undefined &&
            unconnected.map((provider) => (
              <TrayRow key={provider.id}>
                <TrayRowMark>
                  <Logo id={provider.id} />
                </TrayRowMark>
                <TrayRowText title={provider.name} className="flex-1" />
                {manage.allowed && (
                  <Button variant="outline" onClick={() => setConnecting(provider)}>
                    Connect
                  </Button>
                )}
              </TrayRow>
            ))}
        </Tray>
        <ConnectionKeyDialog
          key={connecting?.id ?? "none"}
          open={connecting !== null}
          onOpenChange={(open) => {
            if (!open) setConnecting(null);
          }}
          providers={[connecting].filter((provider) => provider !== null)}
        />
      </Section>
      <Cleanups deadLetters={leftBehind} />
    </>
  );
}
