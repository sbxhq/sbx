import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  type AccountSettings,
  keyOfParts,
  keyPartsComplete,
  type ServiceAccountDetails,
  type ServiceDetails,
} from "@sbx/contract";
import { BusyButton, BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { DialogClose, DialogFooter } from "@sbx/ui/components/dialog";
import { FieldError } from "@sbx/ui/components/field";
import { useQueryClient } from "@tanstack/react-query";
import * as Redacted from "effect/Redacted";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/run-api.ts";
import { KeyFields } from "../shared/key-fields.tsx";
import { KeyGuideHint } from "../shared/key-guide-hint.tsx";
import { runPending } from "../shared/run-pending.ts";
import { SavedSecret } from "../shared/saved-secret.tsx";
import { SavedSettings } from "../shared/saved-settings.tsx";
import { SettingFields } from "../shared/setting-fields.tsx";
import { serviceAccountsQuery } from "./use-service-accounts.ts";

/**
 * Connects a service with its key, or edits an account: its key, kept behind a mask until replaced,
 * and its settings, shown as they are since they can't change. sbx checks a new key first and reads
 * what it can from the account; the settings it can't guess are picked from what the key reaches.
 * In a dialog its buttons sit in the dialog's footer with Cancel; inline, in a row under the fields.
 */
export function ServiceAccountForm(props: {
  service: ServiceDetails;
  serviceAccount: ServiceAccountDetails | null;
  footer: "dialog" | "inline";
  onDone: () => void;
}) {
  const { service, serviceAccount } = props;
  const queryClient = useQueryClient();
  const [keyParts, setKeyParts] = useState<ReadonlyArray<string>>(service.keyParts.map(() => ""));
  // Settings picked from what the key reaches come after it is checked; the others show at once.
  const hasListedSettings = service.accountSettings.some(({ choices }) => choices === "listed");
  const [settings, setSettings] = useState<AccountSettings | null>(() => {
    if (serviceAccount !== null || service.accountSettings.length === 0) return null;
    if (hasListedSettings) return null;
    return {};
  });
  const [error, setError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(serviceAccount === null);
  const [works, setWorks] = useState(false);
  const key = Redacted.make(keyOfParts(keyParts));
  const needsSettings = serviceAccount === null && service.accountSettings.length > 0;
  const settingsComplete =
    settings !== null &&
    service.accountSettings.every((definition) => (settings[definition.name] ?? "") !== "");
  // A key is tested with the settings it will be used with; before they are picked, reading what
  // the key reaches (as Continue does) tests it.
  let testSettings: AccountSettings | null = serviceAccount?.settings ?? {};
  if (needsSettings) testSettings = null;
  if (needsSettings && settingsComplete) testSettings = settings;
  const testKey = async () => {
    setError(null);
    setWorks(false);
    if (testSettings === null) {
      await runApi((client) =>
        client.service.detectSettings({ params: { serviceId: service.id }, payload: { key } }),
      );
      setWorks(true);
      return;
    }
    await runApi((client) =>
      client.service.testKey({
        params: { serviceId: service.id },
        payload: { key, settings: testSettings },
      }),
    );
    setWorks(true);
  };
  const finish = async () => {
    await queryClient.invalidateQueries({ queryKey: serviceAccountsQuery.queryKey });
    props.onDone();
  };
  const submit = async () => {
    setError(null);
    if (!replacing) {
      props.onDone();
      return;
    }
    if (!keyPartsComplete(keyParts)) throw new Error("Paste the key.");
    if (serviceAccount !== null) {
      await runApi((client) =>
        client.service.replaceAccountKey({
          params: { serviceAccountId: serviceAccount.id },
          payload: { key },
        }),
      );
      await finish();
      return;
    }
    if (needsSettings && settings === null) {
      setSettings(
        await runApi((client) =>
          client.service.detectSettings({ params: { serviceId: service.id }, payload: { key } }),
        ),
      );
      return;
    }
    if (needsSettings && !settingsComplete) throw new Error("Pick each setting.");
    await runApi((client) =>
      client.service.addAccount({
        payload: { serviceId: service.id, key, settings: settings ?? {} },
      }),
    );
    captureAnalyticsEvent("service connected", { service: service.id });
    await finish();
  };
  let action = `Connect ${service.name}`;
  if (serviceAccount !== null) action = "Save";
  // Before the settings are picked, the main button reads what the key reaches, which tests it too.
  const checksKey = needsSettings && settings === null;
  if (checksKey) action = "Check key";
  let keyLabel = "Key";
  if (service.keyParts.length === 1) keyLabel = service.keyParts[0] ?? keyLabel;
  let keyError: string | null = null;
  if (settings === null) keyError = error;
  const test = replacing && !checksKey && (
    <BusyButton
      type="button"
      variant="outline"
      className="sm:mr-auto"
      disabled={!keyPartsComplete(keyParts) || (testSettings === null && !hasListedSettings)}
      onAction={testKey}
      onError={(failure) => setError(errorMessage(failure))}
    >
      Test
    </BusyButton>
  );
  const submitButton = (
    <Button type="submit">
      <BusyLabel>{action}</BusyLabel>
    </Button>
  );
  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={runPending(submit, (failure) => setError(errorMessage(failure)))}
    >
      {!replacing && (
        <SavedSecret
          label={keyLabel}
          ending={serviceAccount?.keyEnding ?? null}
          onReplace={() => setReplacing(true)}
        />
      )}
      <fieldset
        disabled={settings !== null && hasListedSettings}
        hidden={!replacing}
        className="contents"
      >
        <KeyFields
          keyParts={service.keyParts}
          values={keyParts}
          onChange={(values) => {
            setKeyParts(values);
            setError(null);
            setWorks(false);
          }}
          error={keyError}
          works={works}
        >
          <KeyGuideHint name={service.name} keyGuideUrl={service.keyGuideUrl} />
        </KeyFields>
      </fieldset>
      {serviceAccount !== null && (
        <SavedSettings definitions={service.accountSettings} settings={serviceAccount.settings} />
      )}
      {settings !== null && (
        <SettingFields
          owner={service.id}
          definitions={service.accountSettings}
          settings={settings}
          listChoices={(setting, accountSettings, signal) =>
            runApi(
              (client) =>
                client.service.settingChoices({
                  params: { serviceId: service.id },
                  payload: { key, setting, settings: accountSettings },
                }),
              signal,
            )
          }
          onChange={(accountSettings) => {
            setSettings(accountSettings);
            setError(null);
          }}
        />
      )}
      {settings !== null && <FieldError>{error}</FieldError>}
      {props.footer === "dialog" && (
        <DialogFooter>
          {test}
          <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          {submitButton}
        </DialogFooter>
      )}
      {props.footer === "inline" && (
        <div className="flex flex-wrap gap-2">
          {test}
          {submitButton}
        </div>
      )}
    </form>
  );
}
