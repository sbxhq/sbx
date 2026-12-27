import { type ConnectionDetails, ImageStatuses } from "@sbx/contract";
import { BusyButton, BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldError, FieldLabel, FieldTitle } from "@sbx/ui/components/field";
import { RadioGroup, RadioGroupItem } from "@sbx/ui/components/radio-group";
import { Spinner } from "@sbx/ui/components/spinner";
import { Tray, TrayRow, TrayRowMark, TrayRowText } from "@sbx/ui/components/tray";
import { CheckIcon } from "lucide-react";

import { errorMessage } from "../account/auth-client.ts";
import { useAllows } from "../account/use-allows.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { useConnectProvider } from "../connections/use-connect-provider.ts";
import { useProviders } from "../connections/use-providers.ts";
import { KeyFields } from "../shared/key-fields.tsx";
import { KeyGuideHint } from "../shared/key-guide-hint.tsx";
import { Logo } from "../shared/logo.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { runPending } from "../shared/run-pending.ts";
import { SettingFields } from "../shared/setting-fields.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { baseImageLineOf } from "./base-image-line-of.ts";

/**
 * The first step: the team's connected providers with their base image, or the form that
 * connects one with its key, typed here so it never passes through the agent's chat.
 */
export function ProviderStep(props: {
  connections: ReadonlyArray<ConnectionDetails>;
  /** Keeps the step open once its form connects, to show the base image starting. */
  onConnected: () => void;
}) {
  if (props.connections.length > 0) {
    return (
      <Tray aria-label="Connected providers">
        {props.connections.map((connection) => {
          const building =
            connection.baseImageStatus === ImageStatuses.Building ||
            connection.baseImageStatus === null;
          return (
            <TrayRow key={connection.id}>
              <TrayRowMark>
                <Logo id={connection.providerId} />
              </TrayRowMark>
              <TrayRowText
                className="flex-1"
                title={connection.providerName}
                detail={baseImageLineOf(connection)}
              />
              {building && <Spinner aria-label="Building" />}
              {connection.baseImageStatus === ImageStatuses.Built && (
                <CheckIcon aria-hidden="true" className="size-4" />
              )}
            </TrayRow>
          );
        })}
      </Tray>
    );
  }
  return <ConnectProviderForm onConnected={props.onConnected} />;
}

function ConnectProviderForm(props: { onConnected: () => void }) {
  const providers = useProviders();
  const manage = useAllows("manageConnections");
  const currentAccount = useCurrentAccount();
  const connecting = useConnectProvider(providers.data ?? []);
  const { provider, name, keyParts, values, settings, error, works } = connecting;
  let keyError: string | null = null;
  if (settings === null) keyError = error;
  let action = `Connect ${name}`;
  if (connecting.checksKey) action = "Check key";
  if (providers.isPending || currentAccount.isPending) {
    return (
      <Tray>
        <SkeletonRows count={4}>
          <TrayRowText title="Provider" />
        </SkeletonRows>
      </Tray>
    );
  }
  if (!manage.allowed) {
    return (
      <Tray>
        <RowMessage title="Only a team owner can add a provider" />
      </Tray>
    );
  }
  return (
    <form
      noValidate
      className="grid gap-6"
      onSubmit={runPending(
        () => {
          connecting.setError(null);
          return connecting.connect().then((connected) => {
            if (connected) props.onConnected();
          });
        },
        (failure) => connecting.setError(errorMessage(failure)),
      )}
    >
      <Field>
        <FieldLabel id="onboarding-provider-label">Provider</FieldLabel>
        <RadioGroup
          aria-labelledby="onboarding-provider-label"
          value={provider?.id ?? ""}
          onValueChange={(value) => connecting.choose(String(value))}
        >
          {(providers.data ?? []).map((each) => (
            <FieldLabel key={each.id} htmlFor={`onboarding-provider-${each.id}`}>
              <Field orientation="horizontal">
                <Logo id={each.id} inline />
                <FieldTitle className="flex-1">{each.name}</FieldTitle>
                <RadioGroupItem value={each.id} id={`onboarding-provider-${each.id}`} />
              </Field>
            </FieldLabel>
          ))}
        </RadioGroup>
      </Field>
      <fieldset disabled={settings !== null && connecting.hasListedSettings} className="contents">
        <KeyFields
          key={provider?.id}
          keyParts={keyParts}
          values={values}
          onChange={connecting.type}
          error={keyError}
          works={works}
        >
          <KeyGuideHint name={name} keyGuideUrl={provider?.keyGuideUrl ?? null} />
        </KeyFields>
      </fieldset>
      {provider !== undefined && settings !== null && (
        <>
          <SettingFields
            owner={provider.id}
            definitions={connecting.definitions}
            settings={settings}
            listChoices={connecting.listChoices}
            onChange={connecting.pick}
          />
          <FieldError>{error}</FieldError>
        </>
      )}
      <div className="flex items-center justify-between gap-3">
        {!connecting.checksKey && (
          <BusyButton
            type="button"
            variant="outline"
            disabled={!connecting.testable}
            onAction={connecting.test}
            onError={(failure) => connecting.setError(errorMessage(failure))}
          >
            Test
          </BusyButton>
        )}
        <Button type="submit" className="ml-auto">
          <BusyLabel>{action}</BusyLabel>
        </Button>
      </div>
    </form>
  );
}
