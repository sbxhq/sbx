import type { ProviderDetails } from "@sbx/contract";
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
import { Field, FieldError, FieldLabel, FieldTitle } from "@sbx/ui/components/field";
import { RadioGroup, RadioGroupItem } from "@sbx/ui/components/radio-group";

import { errorMessage } from "../account/auth-client.ts";
import { KeyFields } from "../shared/key-fields.tsx";
import { KeyGuideHint } from "../shared/key-guide-hint.tsx";
import { Logo } from "../shared/logo.tsx";
import { runPending } from "../shared/run-pending.ts";
import { SettingFields } from "../shared/setting-fields.tsx";
import { useConnectProvider } from "./use-connect-provider.ts";

/**
 * Connects a provider with a key typed by hand, in a dialog (`useConnectProvider`), with the
 * settings its connections need picked once the key is read.
 */
export function ConnectionKeyDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providers?: ReadonlyArray<ProviderDetails>;
}) {
  const providers = props.providers ?? [];
  const connecting = useConnectProvider(providers);
  const { provider, name, keyParts, values, settings, error, works } = connecting;
  const save = async () => {
    if (await connecting.connect()) props.onOpenChange(false);
  };
  let keyError: string | null = null;
  if (settings === null) keyError = error;
  let action = `Connect ${name}`;
  if (connecting.checksKey) action = "Check key";
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="md">
        <form
          noValidate
          className="grid gap-4"
          onSubmit={runPending(
            () => {
              connecting.setError(null);
              return save();
            },
            (failure) => connecting.setError(errorMessage(failure)),
          )}
        >
          <DialogHeader>
            <DialogTitle>Connect {name}</DialogTitle>
          </DialogHeader>
          {providers.length > 1 && (
            <Field>
              <FieldLabel id="provider-label">Provider</FieldLabel>
              <RadioGroup
                aria-labelledby="provider-label"
                value={provider?.id}
                onValueChange={(value) => connecting.choose(String(value))}
              >
                {providers.map((each) => (
                  <FieldLabel key={each.id} htmlFor={`provider-${each.id}`}>
                    <Field orientation="horizontal">
                      <Logo id={each.id} inline />
                      <FieldTitle className="flex-1">{each.name}</FieldTitle>
                      <RadioGroupItem value={each.id} id={`provider-${each.id}`} />
                    </Field>
                  </FieldLabel>
                ))}
              </RadioGroup>
            </Field>
          )}
          <fieldset
            disabled={settings !== null && connecting.hasListedSettings}
            className="contents"
          >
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
          <DialogFooter>
            {!connecting.checksKey && (
              <BusyButton
                type="button"
                variant="outline"
                className="sm:mr-auto"
                disabled={!connecting.testable}
                onAction={connecting.test}
                onError={(failure) => connecting.setError(errorMessage(failure))}
              >
                Test
              </BusyButton>
            )}
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit">
              <BusyLabel>{action}</BusyLabel>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
