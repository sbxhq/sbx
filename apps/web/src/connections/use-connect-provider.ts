import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type AccountSettings,
  keyOfParts,
  keyPartsComplete,
  type ProviderDetails,
  WebhookSetups,
} from "@sbx/contract";
import { useQueryClient } from "@tanstack/react-query";
import * as Redacted from "effect/Redacted";
import { useState } from "react";

import { runApi } from "../shared/run-api.ts";
import { connectionsQuery } from "./use-connections.ts";
import { webhooksQuery } from "./use-webhooks.ts";

/**
 * Connecting one of `providers` with a key typed by hand: which provider, its key's parts, the
 * settings its connections need besides the key, and whether a test passed. sbx checks the key
 * first, so a refused one adds nothing; a provider whose settings are picked from what the key
 * reaches reads them with the key first, which prefills what it can. Where sbx registers the
 * webhook itself, it does so right away. Accepting the key starts the base image.
 */
export const useConnectProvider = (providers: ReadonlyArray<ProviderDetails>) => {
  const queryClient = useQueryClient();
  const [chosenId, setChosenId] = useState<string | undefined>(undefined);
  const provider = providers.find((each) => each.id === chosenId) ?? providers[0];
  const keyParts = provider?.keyParts ?? ["API key"];
  const name = provider?.name ?? "the provider";
  const definitions = provider?.connectionSettings ?? [];
  const [values, setValues] = useState<ReadonlyArray<string>>([]);
  const [pickedSettings, setPickedSettings] = useState<AccountSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [works, setWorks] = useState(false);
  const keyComplete = keyPartsComplete(keyParts.map((_, index) => values[index] ?? ""));
  const key = Redacted.make(keyOfParts(values));
  const needsSettings = definitions.length > 0;
  // Settings picked from what the key reaches come after it is read; the others show at once.
  const hasListedSettings = definitions.some(({ choices }) => choices === "listed");
  let initialSettings: AccountSettings | null = null;
  if (needsSettings && !hasListedSettings) initialSettings = {};
  const settings = pickedSettings ?? initialSettings;
  const settingsComplete =
    settings !== null &&
    definitions.every((definition) => (settings[definition.name] ?? "") !== "");
  // Before the settings are picked, the main action reads what the key reaches, which tests it too.
  const checksKey = needsSettings && settings === null;
  const choose = (providerId: string) => {
    setChosenId(providerId);
    setValues([]);
    setPickedSettings(null);
    setError(null);
    setWorks(false);
  };
  const type = (next: ReadonlyArray<string>) => {
    setValues(next);
    setError(null);
    setWorks(false);
  };
  const pick = (accountSettings: AccountSettings) => {
    setPickedSettings(accountSettings);
    setError(null);
    setWorks(false);
  };
  const detectSettings = (providerId: ProviderDetails["id"]) =>
    runApi((client) =>
      client.connection.detectSettings({ params: { providerId }, payload: { key, apiUrl: null } }),
    );
  const listChoices = (
    setting: string,
    accountSettings: AccountSettings,
    abortSignal: AbortSignal,
  ) => {
    if (provider === undefined) return Promise.resolve([]);
    return runApi(
      (client) =>
        client.connection.settingChoices({
          params: { providerId: provider.id },
          payload: { key, apiUrl: null, setting, settings: accountSettings },
        }),
      abortSignal,
    );
  };
  const test = async () => {
    setError(null);
    setWorks(false);
    if (provider === undefined) return;
    if (needsSettings && !settingsComplete) {
      await detectSettings(provider.id);
      setWorks(true);
      return;
    }
    await runApi((client) =>
      client.connection.testKey({
        payload: { providerId: provider.id, key, apiUrl: null, settings: settings ?? {} },
      }),
    );
    setWorks(true);
  };
  /** Connects the provider, or first reads the settings the key reveals: false until connected. */
  const connect = async () => {
    if (!keyComplete) throw new Error(`Paste your ${name} key.`);
    if (provider === undefined) return false;
    if (checksKey) {
      setPickedSettings(await detectSettings(provider.id));
      return false;
    }
    if (needsSettings && !settingsComplete) throw new Error("Pick each setting.");
    const connection = await runApi((client) =>
      client.connection.add({
        payload: { providerId: provider.id, key, apiUrl: null, settings: settings ?? {} },
      }),
    );
    if (provider.webhookSetup === WebhookSetups.Automatic) {
      await runApi((client) =>
        client.webhook.addWebhook({ payload: { connectionId: connection.id } }),
      );
    }
    captureAnalyticsEvent("provider connected", { provider: provider.id });
    await queryClient.invalidateQueries({ queryKey: connectionsQuery.queryKey });
    await queryClient.invalidateQueries({ queryKey: webhooksQuery.queryKey });
    setValues([]);
    setPickedSettings(null);
    return true;
  };
  return {
    provider,
    name,
    keyParts,
    definitions,
    values,
    settings,
    hasListedSettings,
    checksKey,
    testable: keyComplete && (!needsSettings || settingsComplete || hasListedSettings),
    error,
    works,
    keyComplete,
    choose,
    type,
    pick,
    listChoices,
    test,
    connect,
    setError,
  };
};
