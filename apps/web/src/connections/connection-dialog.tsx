import {
  type ConnectionDetails,
  type ConnectionId,
  keyOfParts,
  keyPartsComplete,
  type ProviderDetails,
  type WebhookDetails,
  WebhookSetups,
  WebhookStatuses,
} from "@sbx/contract";
import { BusyButton, BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import { Switch } from "@sbx/ui/components/switch";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Redacted from "effect/Redacted";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/run-api.ts";
import { CopyField } from "../shared/copy-field.tsx";
import { KeyFields } from "../shared/key-fields.tsx";
import { KeyGuideHint } from "../shared/key-guide-hint.tsx";
import { IGNORED_BY_PASSWORD_MANAGERS } from "../shared/ignored-by-password-managers.ts";
import { runPending } from "../shared/run-pending.ts";
import { SavedSecret } from "../shared/saved-secret.tsx";
import { SavedSettings } from "../shared/saved-settings.tsx";
import { refusedDeliveryOf } from "./connection-status.ts";
import { removeWebhookAndWait } from "./remove-webhook-and-wait.ts";
import { connectionsQuery } from "./use-connections.ts";
import { webhooksQuery } from "./use-webhooks.ts";

/** The URL a connection's provider sends its events to, to set up by hand at the provider. */
export const webhookEndpointQuery = (connectionId: ConnectionId) =>
  queryOptions({
    queryKey: ["webhook-endpoint", connectionId],
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: ({ signal }) =>
      runApi((client) => client.webhook.getWebhookEndpoint({ query: { connectionId } }), signal),
  });

const whenOf = (date: Date) =>
  date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

const webhookStateOf = (webhook: WebhookDetails | null) => {
  if (webhook === null) return null;
  if (webhook.status === WebhookStatuses.Registering) return "Setting up…";
  if (webhook.status === WebhookStatuses.Removing) return "Turning off…";
  if (webhook.error !== null) return webhook.error;
  const refused = refusedDeliveryOf(webhook);
  if (refused !== null) return `Refused an event ${whenOf(refused.refusedAt)}: ${refused.refusal}`;
  if (webhook.lastEventAt !== null) return `Last event ${whenOf(webhook.lastEventAt)}.`;
  return "Working. No events yet.";
};

const failedOf = (webhook: WebhookDetails | null) =>
  webhook !== null && (webhook.error !== null || webhook.status === WebhookStatuses.NotRegistered);

type Part = "key" | "webhook";

/**
 * One connection's settings in one form: its key, kept unless a new one is typed, the settings it
 * was added with, shown as they are since they can't change, and its webhook.
 * Save changes only what changed: a new key is checked first, so a refused one changes nothing.
 */
export function ConnectionDialog(props: {
  connection: ConnectionDetails;
  provider: ProviderDetails;
  webhook: WebhookDetails | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { connection, provider, webhook } = props;
  const queryClient = useQueryClient();
  const manual = provider.webhookSetup === WebhookSetups.Manual;
  const offersWebhook = provider.webhookSetup !== WebhookSetups.Unsupported;
  const settling =
    webhook?.status === WebhookStatuses.Registering || webhook?.status === WebhookStatuses.Removing;
  const [keyValues, setKeyValues] = useState<ReadonlyArray<string>>([]);
  const [webhookOn, setWebhookOn] = useState(webhook !== null);
  const [secret, setSecret] = useState("");
  const [replacingKey, setReplacingKey] = useState(false);
  const [keyWorks, setKeyWorks] = useState(false);
  const [replacingSecret, setReplacingSecret] = useState(false);
  const [failure, setFailure] = useState<{ part: Part; message: string } | null>(null);
  const endpoint = useQuery({
    ...webhookEndpointQuery(connection.id),
    enabled: props.open && manual && webhookOn,
  });
  const openChange = (open: boolean) => {
    if (!open) {
      setKeyValues([]);
      setWebhookOn(webhook !== null);
      setSecret("");
      setReplacingKey(false);
      setKeyWorks(false);
      setReplacingSecret(false);
      setFailure(null);
    }
    props.onOpenChange(open);
  };
  const keyComplete = keyPartsComplete(
    connection.keyParts.map((_, index) => keyValues[index] ?? ""),
  );
  const testKey = async () => {
    setFailure(null);
    setKeyWorks(false);
    const key = Redacted.make(keyOfParts(keyValues));
    await runApi((client) =>
      client.connection.testKey({
        payload: {
          providerId: connection.providerId,
          key,
          apiUrl: connection.apiUrl,
          settings: connection.settings,
        },
      }),
    );
    setKeyWorks(true);
  };
  const saveKey = async () => {
    const keyTyped = keyValues.some((value) => value.trim() !== "");
    if (keyTyped) {
      if (!keyComplete) {
        throw new Error(`Paste your whole ${connection.providerName} key.`);
      }
      const key = Redacted.make(keyOfParts(keyValues));
      await runApi((client) =>
        client.connection.replaceKey({ params: { connectionId: connection.id }, payload: { key } }),
      );
    }
  };
  const saveWebhook = async () => {
    const signingSecret = secret.trim();
    if (webhookOn && manual && webhook === null && signingSecret === "") {
      throw new Error("Paste the signing secret.");
    }
    if (!webhookOn && webhook !== null) await removeWebhookAndWait(webhook.id);
    if (webhookOn && !manual && failedOf(webhook) && webhook !== null) {
      await removeWebhookAndWait(webhook.id);
    }
    if (webhookOn && !manual && (webhook === null || failedOf(webhook))) {
      await runApi((client) =>
        client.webhook.addWebhook({ payload: { connectionId: connection.id } }),
      );
    }
    if (webhookOn && manual && webhook === null) {
      await runApi((client) =>
        client.webhook.addWebhook({
          payload: { connectionId: connection.id, signingSecret: Redacted.make(signingSecret) },
        }),
      );
    }
    if (webhookOn && manual && webhook !== null && signingSecret !== "") {
      await runApi((client) =>
        client.webhook.replaceSigningSecret({
          params: { webhookId: webhook.id },
          payload: { signingSecret: Redacted.make(signingSecret) },
        }),
      );
    }
  };
  // A failure shows under the part it is about.
  const inPart = async (part: Part, step: () => Promise<void>) => {
    try {
      await step();
    } catch (error) {
      if (error instanceof Error) setFailure({ part, message: errorMessage(error) });
      throw error;
    }
  };
  const save = async () => {
    setFailure(null);
    // A saved key stays saved when the webhook then fails, so the row reads both again either way.
    try {
      await inPart("key", saveKey);
      await inPart("webhook", saveWebhook);
    } finally {
      await queryClient.invalidateQueries({ queryKey: connectionsQuery.queryKey });
      await queryClient.invalidateQueries({ queryKey: webhooksQuery.queryKey });
    }
    openChange(false);
  };
  let keyError: string | null = null;
  if (failure?.part === "key") keyError = failure.message;
  let webhookError: string | null = null;
  if (failure?.part === "webhook") webhookError = failure.message;
  let keyLabel = "Key";
  if (connection.keyParts.length === 1) keyLabel = connection.keyParts[0] ?? keyLabel;
  let webhookLine = webhookStateOf(webhook);
  if (webhookOn && webhook === null) webhookLine = "Turns on when you save.";
  if (!webhookOn && webhook !== null) webhookLine = "Turns off when you save.";
  return (
    <Dialog open={props.open} onOpenChange={openChange}>
      <DialogContent size="md">
        <form noValidate className="grid gap-6" onSubmit={runPending(save, () => undefined)}>
          <DialogHeader>
            <DialogTitle>{connection.providerName}</DialogTitle>
          </DialogHeader>
          {!replacingKey && (
            <SavedSecret
              label={keyLabel}
              ending={connection.keyEnding}
              onReplace={() => setReplacingKey(true)}
            />
          )}
          {replacingKey && (
            <KeyFields
              keyParts={connection.keyParts}
              values={keyValues}
              onChange={(values) => {
                setKeyValues(values);
                setFailure(null);
                setKeyWorks(false);
              }}
              error={keyError}
              works={keyWorks}
            >
              <KeyGuideHint name={connection.providerName} keyGuideUrl={provider.keyGuideUrl} />
            </KeyFields>
          )}
          <SavedSettings
            definitions={connection.connectionSettings}
            settings={connection.settings}
          />
          {offersWebhook && (
            <div className="grid gap-3">
              <Field orientation="horizontal" data-invalid={webhookError !== null && !manual}>
                <FieldContent>
                  <FieldLabel htmlFor="webhook-on">Webhook</FieldLabel>
                  {webhookLine !== null && (
                    <FieldDescription role="status">{webhookLine}</FieldDescription>
                  )}
                </FieldContent>
                <Switch
                  id="webhook-on"
                  checked={webhookOn}
                  disabled={settling}
                  onCheckedChange={(webhookChecked) => {
                    setWebhookOn(webhookChecked);
                    setFailure(null);
                  }}
                />
              </Field>
              {webhookOn && manual && (
                <>
                  <CopyField
                    label={`Add this URL in ${connection.providerName}`}
                    value={endpoint.data?.endpointUrl ?? ""}
                  />
                  {webhook !== null && !replacingSecret && (
                    <SavedSecret
                      label="Signing secret"
                      onReplace={() => setReplacingSecret(true)}
                    />
                  )}
                  {(webhook === null || replacingSecret) && (
                    <Field data-invalid={webhookError !== null}>
                      <FieldLabel htmlFor="signing-secret">Signing secret</FieldLabel>
                      <Input
                        id="signing-secret"
                        type="password"
                        mono
                        spellCheck={false}
                        {...IGNORED_BY_PASSWORD_MANAGERS}
                        autoFocus={replacingSecret}
                        aria-invalid={webhookError !== null}
                        aria-describedby="signing-secret-line"
                        value={secret}
                        onChange={(event) => {
                          setSecret(event.target.value);
                          setFailure(null);
                        }}
                      />
                      {webhookError !== null && (
                        <FieldError id="signing-secret-line">{webhookError}</FieldError>
                      )}
                      {webhookError === null && (
                        <FieldDescription id="signing-secret-line" className="min-h-5">
                          {connection.providerName} shows it once you add the URL.
                        </FieldDescription>
                      )}
                    </Field>
                  )}
                </>
              )}
              {!(webhookOn && manual) && webhookError !== null && (
                <FieldError>{webhookError}</FieldError>
              )}
            </div>
          )}
          <DialogFooter>
            {replacingKey && (
              <BusyButton
                type="button"
                variant="outline"
                className="sm:mr-auto"
                disabled={!keyComplete}
                onAction={testKey}
                onError={(error) => setFailure({ part: "key", message: errorMessage(error) })}
              >
                Test
              </BusyButton>
            )}
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit">
              <BusyLabel>Save</BusyLabel>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
