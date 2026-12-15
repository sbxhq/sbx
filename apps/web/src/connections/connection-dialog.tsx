import {
  ImageStatuses,
  type ConnectionDetails,
  type ConnectionId,
  ConnectionKeyRejected,
  KeyStatuses,
  keyOfParts,
  keyPartInput,
  keyPartIsSecret,
  type ProviderDetails,
  type WebhookDetails,
  WebhookRefusalCauses,
  WebhookSetups,
  WebhookSigningSecret,
  WebhookStatuses,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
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
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@sbx/ui/components/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@sbx/ui/components/input-group";
import { Switch } from "@sbx/ui/components/switch";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CopyIcon } from "lucide-react";
import { useId, useState } from "react";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { IGNORED_BY_PASSWORD_MANAGERS } from "../shared/password-managers.ts";
import { KeyPartInput } from "../shared/key-part-input.tsx";
import { SecretFieldInput } from "../shared/secret-field-input.tsx";
import { BuildLog } from "../shared/build-log.tsx";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { announceKeyCheck } from "./announce-key-check.ts";
import { connectionStatusOf, refusedDeliveryOf } from "./connection-status.ts";
import { removeWebhookAndWait } from "./remove-webhook.ts";
import { useConnections } from "./use-connections.ts";
import { useWebhooks } from "./use-webhooks.ts";

/** A key input: required when adding; when managing, empty keeps the saved key. */
const keyInputFor = (partCount: number, keySaved: boolean) => {
  if (keySaved) return Schema.Union([Schema.Literal(""), keyPartInput(partCount)]);
  return keyPartInput(partCount);
};

const connectionValuesFor = (partCount: number, keySaved: boolean) =>
  Schema.Struct({
    keyParts: Schema.mutable(Schema.Array(keyInputFor(partCount, keySaved))),
    webhookOn: Schema.Boolean,
    signingSecret: Schema.Union([Schema.Literal(""), WebhookSigningSecret]),
  });

interface ConnectionValues {
  readonly keyParts: ReadonlyArray<string>;
  readonly webhookOn: boolean;
  readonly signingSecret: string;
}

const isSettling = (webhookDetails: WebhookDetails | null) =>
  webhookDetails?.status === WebhookStatuses.Registering ||
  webhookDetails?.status === WebhookStatuses.Removing;

const addWebhook = (targetConnectionId: ConnectionId, signingSecret: string) => {
  let payload: { connectionId: ConnectionId; signingSecret?: Redacted.Redacted } = {
    connectionId: targetConnectionId,
  };
  if (signingSecret !== "") {
    payload = { connectionId: targetConnectionId, signingSecret: Redacted.make(signingSecret) };
  }
  return runApi((client) => client.webhook.addWebhook({ payload }));
};

/**
 * Adds and manages a connection. The webhook URL names the connection, so adding one with a manual
 * webhook keeps the form open on it. A manual webhook's signing secret is replaced like the key; a
 * webhook whose registration failed is switched off, saved, and added again.
 */
export function ConnectionDialog(props: {
  readonly provider: ProviderDetails;
  readonly connectionId: ConnectionId | null;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { provider } = props;
  const queryClient = useQueryClient();
  const [connectionId, setConnectionId] = useState(props.connectionId);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const keyRefusalId = useId();
  const organizationConnections = useConnections();
  const organizationWebhooks = useWebhooks();
  const connection =
    organizationConnections.data?.find((candidate) => candidate.id === connectionId) ?? null;
  const webhook =
    organizationWebhooks.data?.find((candidate) => candidate.connectionId === connectionId) ?? null;
  const managing = connectionId !== null;
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["connections"] }),
      queryClient.invalidateQueries({ queryKey: ["webhooks"] }),
    ]);

  const addConnection = async (connectionValues: ConnectionValues) => {
    const addedConnection = await runApi((client) =>
      client.connection.add({
        payload: {
          providerId: provider.id,
          key: Redacted.make(keyOfParts(connectionValues.keyParts)),
          apiUrl: null,
        },
      }),
    );
    announceKeyCheck(addedConnection, "added");
    const keyWorks = addedConnection.keyStatus === KeyStatuses.Accepted;
    if (
      connectionValues.webhookOn &&
      keyWorks &&
      provider.webhookSetup === WebhookSetups.Automatic
    ) {
      await addWebhook(addedConnection.id, "");
    }
    // The URL to register exists now: the form stays open on the new connection to show it.
    if (connectionValues.webhookOn && provider.webhookSetup === WebhookSetups.Manual) {
      form.setFieldValue(
        "keyParts",
        provider.keyParts.map(() => ""),
      );
      setConnectionId(addedConnection.id);
      return;
    }
    props.onOpenChange(false);
  };

  const saveConnection = async (
    savedConnectionDetails: ConnectionDetails,
    connectionValues: ConnectionValues,
  ) => {
    const pastedParts = connectionValues.keyParts.filter((keyPart) => keyPart !== "");
    if (pastedParts.length > 0 && pastedParts.length < connectionValues.keyParts.length) {
      throw new Error("Paste every part of the key, or none.");
    }
    if (
      connectionValues.webhookOn &&
      provider.webhookSetup === WebhookSetups.Manual &&
      webhook === null &&
      connectionValues.signingSecret === ""
    ) {
      throw new Error(`Paste the signing secret ${provider.name} shows.`);
    }
    if (pastedParts.length > 0) {
      const updatedConnection = await runApi((client) =>
        client.connection.replaceKey({
          params: { connectionId: savedConnectionDetails.id },
          payload: { key: Redacted.make(keyOfParts(connectionValues.keyParts)) },
        }),
      );
      announceKeyCheck(updatedConnection, "saved");
    }
    if (webhook !== null && connectionValues.webhookOn && connectionValues.signingSecret !== "") {
      await runApi((client) =>
        client.webhook.replaceSigningSecret({
          params: { webhookId: webhook.id },
          payload: { signingSecret: Redacted.make(connectionValues.signingSecret) },
        }),
      );
      toast.success(`${provider.name}'s signing secret saved`);
    }
    if (webhook !== null && !connectionValues.webhookOn) await removeWebhookAndWait(webhook.id);
    if (webhook === null && connectionValues.webhookOn) {
      await addWebhook(savedConnectionDetails.id, connectionValues.signingSecret);
    }
    props.onOpenChange(false);
  };

  const submitConnection = useMutation({
    mutationFn: (connectionValues: ConnectionValues) => {
      if (connection === null) return addConnection(connectionValues);
      return saveConnection(connection, connectionValues);
    },
    onSettled: refresh,
  });
  const removeConnection = useMutation({
    // Checked first, so a refused removal keeps its webhook; then the webhook, or the provider would
    // keep sending events nothing can check.
    mutationFn: async (removedConnectionId: ConnectionId) => {
      await requireRemovable(removedConnectionId);
      if (webhook !== null) await removeWebhookAndWait(webhook.id);
      return runApi((client) =>
        client.connection.remove({ params: { connectionId: removedConnectionId } }),
      );
    },
    onSuccess: () => {
      toast.success(`${provider.name} removed`);
      props.onOpenChange(false);
    },
    onError: (error) => toast.error(`Could not remove: ${errorMessage(error)}`),
    onSettled: () => {
      setConfirmingRemove(false);
      return refresh();
    },
  });
  const form = useForm({
    defaultValues: {
      keyParts: provider.keyParts.map(() => ""),
      webhookOn: webhookOnAtFirst(props.connectionId, webhook, provider),
      signingSecret: "",
    },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(
        connectionValuesFor(provider.keyParts.length, connectionId !== null),
      ),
    },
    onSubmit: ({ value }) => submitConnection.mutate(value),
  });

  let title = `Add ${provider.name}`;
  let submitLabel = "Connect";
  let keyPlaceholder: string | undefined = undefined;
  if (managing) {
    title = provider.name;
    submitLabel = "Save";
    keyPlaceholder = "Saved";
  }
  let signingSecretPlaceholder: string | undefined = undefined;
  if (webhook !== null) signingSecretPlaceholder = "Saved";
  // Shown at the key it is about; any other failure goes below the form.
  let keyRefusal: string | null = null;
  let keyDescribedBy: string | undefined = undefined;
  if (submitConnection.error instanceof ConnectionKeyRejected) {
    keyRefusal = submitConnection.error.message;
    keyDescribedBy = keyRefusalId;
  }
  let problem: string | null = null;
  if (connection !== null) problem = connectionStatusOf(connection, webhook).problem;

  return (
    <Dialog open onOpenChange={props.onOpenChange}>
      <DialogContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
            </DialogHeader>
            {problem !== null && (
              <Alert variant="destructive">
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            )}
            {provider.keyParts.map((keyPart, index) => (
              <Field key={keyPart}>
                <FieldLabel htmlFor={`keyParts[${index}]`}>{keyPart}</FieldLabel>
                <form.Field name={`keyParts[${index}]`}>
                  {(field) => (
                    <KeyPartInput
                      field={field}
                      secret={keyPartIsSecret(index, provider.keyParts.length)}
                      placeholder={keyPlaceholder}
                      invalid={keyRefusal !== null || !field.state.meta.isValid}
                      describedBy={keyDescribedBy}
                    />
                  )}
                </form.Field>
                {index === provider.keyParts.length - 1 && (
                  <FieldError id={keyRefusalId}>{keyRefusal}</FieldError>
                )}
              </Field>
            ))}
            {managing && (
              <FieldDescription>Leave the key empty to keep the saved one.</FieldDescription>
            )}
            {connection !== null && (
              <>
                <FieldSeparator />
                <BaseImageField connection={connection} />
              </>
            )}
            {provider.webhookSetup !== WebhookSetups.Unsupported && (
              <>
                <FieldSeparator />
                <form.Field name="webhookOn">
                  {(field) => (
                    <Field orientation="horizontal">
                      <FieldContent>
                        <FieldLabel htmlFor="webhookOn">Webhook</FieldLabel>
                        <FieldDescription>
                          {webhookDescriptionOf(
                            webhook,
                            provider,
                            field.state.value,
                            connectionId === null,
                          )}
                        </FieldDescription>
                      </FieldContent>
                      <Switch
                        id="webhookOn"
                        checked={field.state.value}
                        disabled={isSettling(webhook)}
                        onCheckedChange={(checked) => field.handleChange(checked)}
                      />
                    </Field>
                  )}
                </form.Field>
                <form.Subscribe selector={(state) => state.values.webhookOn}>
                  {(webhookOn) =>
                    webhookOn &&
                    provider.webhookSetup === WebhookSetups.Manual &&
                    connectionId !== null && (
                      <>
                        <WebhookUrlField connectionId={connectionId} />
                        <Field>
                          <FieldLabel htmlFor="signingSecret">Signing secret</FieldLabel>
                          <form.Field name="signingSecret">
                            {(field) => (
                              <SecretFieldInput
                                field={field}
                                placeholder={signingSecretPlaceholder}
                              />
                            )}
                          </form.Field>
                          {webhook !== null && (
                            <FieldDescription>
                              Leave it empty to keep the saved one.
                            </FieldDescription>
                          )}
                        </Field>
                      </>
                    )
                  }
                </form.Subscribe>
              </>
            )}
            {submitConnection.isError && keyRefusal === null && (
              <Alert variant="destructive">
                <AlertTitle>That didn't work</AlertTitle>
                <AlertDescription>{errorMessage(submitConnection.error)}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              {connection !== null && (
                <Button
                  type="button"
                  variant="ghost"
                  className="sm:mr-auto"
                  onClick={() => setConfirmingRemove(true)}
                >
                  Remove
                </Button>
              )}
              <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={submitConnection.isPending}>
                {submitLabel}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
        {connection !== null && (
          <ConfirmDialog
            open={confirmingRemove}
            onOpenChange={setConfirmingRemove}
            title={`Remove ${provider.name}?`}
            description={removeDescriptionOf(provider, webhook)}
            confirmLabel="Remove"
            pending={removeConnection.isPending}
            onConfirm={() => removeConnection.mutate(connection.id)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The server checks again in its own transaction. */
const requireRemovable = async (connectionId: ConnectionId) => {
  const [organizationSandboxes, organizationDeadLetters] = await Promise.all([
    runApi((client) => client.sandbox.list()),
    runApi((client) => client.deadLetter.list()),
  ]);
  if (organizationSandboxes.some((sandbox) => sandbox.connectionId === connectionId)) {
    throw new Error("Delete its sandboxes first.");
  }
  if (
    organizationDeadLetters.some(
      ({ target }) => target._tag === "Connection" && target.connectionId === connectionId,
    )
  ) {
    throw new Error("Retry or dismiss its dead letters first.");
  }
};

const removeDescriptionOf = (
  providerDetails: ProviderDetails,
  webhookDetails: WebhookDetails | null,
) => {
  const description =
    "sbx forgets its key and webhook. A connection with sandboxes can't be removed.";
  if (webhookDetails !== null && providerDetails.webhookSetup === WebhookSetups.Manual) {
    return `${description} Also delete its webhook in ${providerDetails.name}.`;
  }
  return description;
};

const webhookDescriptionOf = (
  webhookDetails: WebhookDetails | null,
  providerDetails: ProviderDetails,
  webhookOn: boolean,
  awaitingConnection: boolean,
) => {
  if (webhookDetails?.status === WebhookStatuses.Registering) return "Turning on…";
  if (webhookDetails?.status === WebhookStatuses.Removing) return "Turning off…";
  const manual = providerDetails.webhookSetup === WebhookSetups.Manual;
  // A new secret only fixes a refused signature or a missing secret; the reason is in the alert.
  const refusalCause = refusedDeliveryOf(webhookDetails)?.refusalCause;
  const secretRefused = webhookOn && refusalCause === WebhookRefusalCauses.SigningSecret;
  if (secretRefused && manual) {
    return `Replace the signing secret below with the one ${providerDetails.name} shows.`;
  }
  if (secretRefused) return "Switch it off and Save, then turn it on again for a new secret.";
  if (webhookOn && refusalCause === WebhookRefusalCauses.Connection) {
    return "Replace the API key above so sbx can check its deliveries.";
  }
  if (webhookOn && refusalCause !== undefined) {
    return `sbx refuses ${providerDetails.name}'s deliveries for the reason above.`;
  }
  const failed =
    webhookDetails !== null &&
    (webhookDetails.error !== null || webhookDetails.status === WebhookStatuses.NotRegistered);
  if (failed && webhookOn) return "Switch it off and Save to remove it.";
  // sbx can't delete what the operator registered at the provider.
  if (manual && webhookDetails !== null && !webhookOn) {
    return `On Save, also delete it in ${providerDetails.name}.`;
  }
  if (manual && webhookOn && awaitingConnection) {
    return `After you connect, copy its URL to ${providerDetails.name}.`;
  }
  return `${providerDetails.name} tells sbx about changes right away.`;
};

const webhookOnAtFirst = (
  connectionId: ConnectionId | null,
  webhookDetails: WebhookDetails | null,
  providerDetails: ProviderDetails,
) => {
  if (connectionId !== null) return webhookDetails !== null;
  return providerDetails.webhookSetup === WebhookSetups.Automatic;
};

const copyUrl = (endpointUrl: string) =>
  navigator.clipboard.writeText(endpointUrl).then(
    () => toast.success("URL copied"),
    () => toast.error("Could not copy; select the URL and copy it."),
  );

function WebhookUrlField(props: { readonly connectionId: ConnectionId }) {
  const { connectionId } = props;
  const webhookEndpoint = useQuery({
    queryKey: ["webhook-endpoint", connectionId],
    queryFn: ({ signal }) =>
      runApi((client) => client.webhook.getWebhookEndpoint({ query: { connectionId } }), signal),
  });
  const endpointUrl = webhookEndpoint.data?.endpointUrl ?? "";
  return (
    <Field>
      <FieldLabel htmlFor="endpoint-url">URL</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id="endpoint-url"
          readOnly
          value={endpointUrl}
          {...IGNORED_BY_PASSWORD_MANAGERS}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            aria-label="Copy the URL"
            size="icon-xs"
            disabled={endpointUrl === ""}
            onClick={() => copyUrl(endpointUrl)}
          >
            <CopyIcon />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </Field>
  );
}

/** What the connection's base image is doing, in a sentence. */
const baseImageDescriptionOf = (connectionDetails: ConnectionDetails) => {
  const hasImage = connectionDetails.baseImageBuiltAt !== null;
  if (connectionDetails.baseImageStatus === ImageStatuses.Building) {
    if (hasImage) return "Building a new one; sandboxes start from the current one meanwhile.";
    return "Building it; sandboxes can start once it is built.";
  }
  if (connectionDetails.baseImageStatus === ImageStatuses.Failed) {
    if (hasImage) return "The last build failed; sandboxes start from the previous one.";
    return "The last build failed; no sandbox can start until one builds.";
  }
  if (connectionDetails.baseImageBuiltAt === null) {
    return "Not built yet. Sandboxes start from it, so build it first.";
  }
  const builtAt = connectionDetails.baseImageBuiltAt.toLocaleString();
  if (connectionDetails.baseImageBehind) {
    return `Built ${builtAt} from older steps than sbx has now, so new sandboxes miss what was added since. sbx rebuilds it tonight.`;
  }
  return `Built ${builtAt}. Sandboxes start from it.`;
};

function BaseImageField(props: { readonly connection: ConnectionDetails }) {
  const { connection } = props;
  const queryClient = useQueryClient();
  const building = connection.baseImageStatus === ImageStatuses.Building;
  const showsLog = building || connection.baseImageStatus === ImageStatuses.Failed;
  const baseImageLog = useQuery({
    // Keyed by whether it builds, so the log is fetched once more when a build ends: its last
    // lines, the failure's included, came after the last poll.
    queryKey: ["base-image-log", connection.id, building],
    queryFn: ({ signal }) =>
      runApi(
        (client) => client.connection.baseImageLog({ params: { connectionId: connection.id } }),
        signal,
      ),
    enabled: showsLog,
    refetchInterval: () => {
      if (building) return 2000;
      return false;
    },
    placeholderData: (previousLog) => previousLog,
  });
  const log = baseImageLog.data?.log ?? "";
  const buildBaseImage = useMutation({
    mutationFn: () =>
      runApi((client) =>
        client.connection.buildBaseImage({ params: { connectionId: connection.id } }),
      ),
    onError: (error) => toast.error(`Could not build the image: ${errorMessage(error)}`),
    // The log too, after the list: a build that fails before the list shows Building leaves the
    // log's key unchanged, and a log read only once the list did is no older than its status.
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      await queryClient.invalidateQueries({ queryKey: ["base-image-log", connection.id] });
    },
  });
  let buildLabel = "Build";
  if (connection.baseImageBuiltAt !== null) buildLabel = "Rebuild";
  if (connection.baseImageStatus === ImageStatuses.Building) buildLabel = "Restart";
  return (
    <Field>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel>Base image</FieldLabel>
          <FieldDescription>{baseImageDescriptionOf(connection)}</FieldDescription>
          {connection.baseImageStatus === ImageStatuses.Failed &&
            connection.baseImageError !== null && (
              <FieldError>{connection.baseImageError}</FieldError>
            )}
        </FieldContent>
        <Button
          type="button"
          variant="outline"
          size="sm"
          // While building it stays offered: sbx starts a build that stopped answering again, and
          // says so when one is still running.
          disabled={buildBaseImage.isPending}
          onClick={() => buildBaseImage.mutate()}
        >
          {buildLabel}
        </Button>
      </Field>
      {showsLog && log !== "" && <BuildLog log={log} />}
    </Field>
  );
}
