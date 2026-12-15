import {
  keyOfParts,
  keyPartInput,
  keyPartIsSecret,
  keyPartsComplete,
  type ServiceAccountDetails,
  ServiceAccountKeyRejected,
  type ServiceAccountSettingDefinition,
  ServiceAccountSettingInvalid,
  type ServiceDetails,
  type ServiceSettingChoice,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@sbx/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { Input } from "@sbx/ui/components/input";
import { useForm } from "@tanstack/react-form";
import { ExternalLinkIcon } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { IGNORED_BY_PASSWORD_MANAGERS } from "../shared/password-managers.ts";
import { KeyPartInput } from "../shared/key-part-input.tsx";
import { ConfirmDialog } from "../shared/confirm-dialog.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { serviceAccountStatusOf } from "./service-account-status.ts";
import { useServiceAccounts } from "./use-service-accounts.ts";

/** A key input: required when adding; when managing, empty keeps the saved key. */
const keyInputFor = (partCount: number, keySaved: boolean) => {
  if (keySaved) return Schema.Union([Schema.Literal(""), keyPartInput(partCount)]);
  return keyPartInput(partCount);
};

const ChosenSetting = Schema.String.check(Schema.isNonEmpty({ message: "Choose one" }));

/** When managing, the settings are saved already and only shown. */
const settingInputFor = (keySaved: boolean) => {
  if (keySaved) return Schema.String;
  return ChosenSetting;
};

const accountValuesFor = (partCount: number, keySaved: boolean) =>
  Schema.Struct({
    keyParts: Schema.mutable(Schema.Array(keyInputFor(partCount, keySaved))),
    settings: Schema.Record(Schema.String, settingInputFor(keySaved)),
  });

interface AccountValues {
  readonly keyParts: ReadonlyArray<string>;
  readonly settings: Readonly<Record<string, string>>;
}

const keyOf = (keyParts: ReadonlyArray<string>) => Redacted.make(keyOfParts(keyParts));

/** What the key reveals, and the choices of each setting, asked with the key just pasted. */
const readKey = async (serviceDetails: ServiceDetails, keyParts: ReadonlyArray<string>) => {
  const detectedSettings = await runApi((client) =>
    client.service.detectSettings({
      params: { serviceId: serviceDetails.id },
      payload: { key: keyOf(keyParts) },
    }),
  );
  // A fixed setting's choices are its own; one that depends on another waits for it.
  const listedSettings = serviceDetails.accountSettings.filter(
    (definition) =>
      definition.choices === "listed" &&
      (definition.dependsOn === undefined || detectedSettings[definition.dependsOn] !== undefined),
  );
  const choices = await Promise.all(
    listedSettings.map(async (definition) => {
      const settingChoices = await listChoices(
        serviceDetails,
        keyParts,
        definition.name,
        detectedSettings,
      );
      return [definition.name, settingChoices] as const;
    }),
  );
  return { detectedSettings, choices: Object.fromEntries(choices) };
};

const listChoices = (
  serviceDetails: ServiceDetails,
  keyParts: ReadonlyArray<string>,
  setting: string,
  settings: Readonly<Record<string, string>>,
) =>
  runApi((client) =>
    client.service.settingChoices({
      params: { serviceId: serviceDetails.id },
      payload: { key: keyOf(keyParts), setting, settings },
    }),
  );

/**
 * Adds and manages a service account. Pasting the key asks the service what it reveals (the only
 * project there is) and what each setting can be, so the pickers come filled in.
 */
export function ServiceAccountDialog(props: {
  readonly service: ServiceDetails;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { service } = props;
  const queryClient = useQueryClient();
  const serviceAccounts = useServiceAccounts();
  const serviceAccount =
    serviceAccounts.data?.find((candidate) => candidate.serviceId === service.id) ?? null;
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [choices, setChoices] = useState<Readonly<
    Record<string, ReadonlyArray<ServiceSettingChoice>>
  > | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["service-accounts"] });

  const keyRead = useMutation({
    mutationFn: (keyParts: ReadonlyArray<string>) => readKey(service, keyParts),
    onSuccess: ({ detectedSettings, choices: settingChoices }) => {
      setChoices(settingChoices);
      for (const definition of service.accountSettings) {
        const detected = detectedSettings[definition.name];
        if (detected !== undefined && form.getFieldValue(`settings.${definition.name}`) === "") {
          form.setFieldValue(`settings.${definition.name}`, detected);
        }
      }
    },
  });

  /** A setting others depend on changed: theirs are cleared and listed again for it. */
  const dependentsRead = useMutation({
    mutationFn: async (changedSetting: string) => {
      const dependents = service.accountSettings.filter(
        (definition) => definition.dependsOn === changedSetting,
      );
      const settings = form.getFieldValue("settings");
      const keyParts = form.getFieldValue("keyParts");
      return Promise.all(
        dependents.map(async (definition) => {
          form.setFieldValue(`settings.${definition.name}`, "");
          const settingChoices = await listChoices(service, keyParts, definition.name, settings);
          return [definition.name, settingChoices] as const;
        }),
      );
    },
    onSuccess: (dependentChoices) =>
      setChoices((previous) => ({ ...previous, ...Object.fromEntries(dependentChoices) })),
  });

  const submitAccount = useMutation({
    mutationFn: async (accountValues: AccountValues) => {
      if (serviceAccount === null) {
        return runApi((client) =>
          client.service.addAccount({
            payload: {
              serviceId: service.id,
              key: keyOf(accountValues.keyParts),
              settings: accountValues.settings,
            },
          }),
        );
      }
      const pastedParts = accountValues.keyParts.filter((keyPart) => keyPart !== "");
      if (pastedParts.length === 0) return serviceAccount;
      if (pastedParts.length < accountValues.keyParts.length) {
        throw new Error("Paste every part of the key, or none.");
      }
      return runApi((client) =>
        client.service.replaceAccountKey({
          params: { serviceAccountId: serviceAccount.id },
          payload: { key: keyOf(accountValues.keyParts) },
        }),
      );
    },
    onSuccess: (savedAccount) => {
      announceKeyCheck(savedAccount);
      props.onOpenChange(false);
    },
    onSettled: refresh,
  });

  const checkAccount = useMutation({
    mutationFn: (checkedServiceAccountDetails: ServiceAccountDetails) =>
      runApi((client) =>
        client.service.checkAccount({
          params: { serviceAccountId: checkedServiceAccountDetails.id },
        }),
      ),
    onSuccess: announceKeyCheck,
    onError: (error) => toast.error(`Could not check: ${errorMessage(error)}`),
    onSettled: refresh,
  });

  const removeAccount = useMutation({
    mutationFn: (removedServiceAccountDetails: ServiceAccountDetails) =>
      runApi((client) =>
        client.service.removeAccount({
          params: { serviceAccountId: removedServiceAccountDetails.id },
        }),
      ),
    onSuccess: () => {
      toast.success(`${service.name} removed`);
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
      keyParts: service.keyParts.map(() => ""),
      settings: Object.fromEntries(
        service.accountSettings.map((definition) => [definition.name, ""]),
      ),
    },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(
        accountValuesFor(service.keyParts.length, serviceAccount !== null),
      ),
    },
    onSubmit: ({ value }) => submitAccount.mutate(value),
  });

  const readPastedKey = () => {
    if (serviceAccount !== null) return;
    const keyParts = form.getFieldValue("keyParts");
    if (!keyPartsComplete(keyParts)) return;
    keyRead.mutate(keyParts);
  };

  // Shown at the field it is about; any other failure goes below the form.
  const refusal = submitAccount.error ?? keyRead.error ?? dependentsRead.error;
  let keyRefusal: string | null = null;
  let settingRefusal: ServiceAccountSettingInvalid | null = null;
  if (refusal instanceof ServiceAccountKeyRejected) keyRefusal = refusal.message;
  if (refusal instanceof ServiceAccountSettingInvalid) settingRefusal = refusal;
  const otherRefusal = refusal !== null && keyRefusal === null && settingRefusal === null;

  let title = `Add ${service.name}`;
  let submitLabel = "Add";
  let keyPlaceholder: string | undefined = undefined;
  if (serviceAccount !== null) {
    title = service.name;
    submitLabel = "Save";
    keyPlaceholder = "Saved";
  }
  const problem = serviceAccountStatusOf(serviceAccount).problem;

  return (
    <Dialog open onOpenChange={props.onOpenChange}>
      <DialogContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              {serviceAccount !== null && (
                <DialogDescription>{accountDescriptionOf(serviceAccount)}</DialogDescription>
              )}
              {serviceAccount === null && (
                <DialogDescription>
                  Paste the organization's {service.name} key; sbx fills in what it can find out.
                  The key stays with sbx and never reaches a sandbox.
                </DialogDescription>
              )}
            </DialogHeader>
            {problem !== null && (
              <Alert variant="destructive">
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            )}
            {service.keyParts.map((keyPart, index) => (
              <Field key={keyPart}>
                <FieldLabel htmlFor={`keyParts[${index}]`}>{keyPart}</FieldLabel>
                <form.Field
                  name={`keyParts[${index}]`}
                  listeners={{ onBlur: readPastedKey, onChange: () => keyRead.reset() }}
                >
                  {(field) => (
                    <KeyPartInput
                      field={field}
                      secret={keyPartIsSecret(index, service.keyParts.length)}
                      placeholder={keyPlaceholder}
                      invalid={keyRefusal !== null || !field.state.meta.isValid}
                    />
                  )}
                </form.Field>
                {index === service.keyParts.length - 1 && <FieldError>{keyRefusal}</FieldError>}
              </Field>
            ))}
            {serviceAccount !== null && (
              <FieldDescription>Leave the key empty to keep the saved one.</FieldDescription>
            )}
            {service.keyGuideUrl !== null && (
              <FieldDescription>
                <a
                  href={service.keyGuideUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 underline underline-offset-4"
                >
                  How to make the key in {service.name}
                  <ExternalLinkIcon className="size-3" />
                </a>
              </FieldDescription>
            )}
            {keyRead.isPending && (
              <FieldDescription>Asking {service.name} what the key reveals…</FieldDescription>
            )}
            {service.accountSettings.length > 0 && <FieldSeparator />}
            {service.accountSettings.map((definition) => (
              <Field key={definition.name}>
                <FieldLabel htmlFor={`settings.${definition.name}`}>{definition.label}</FieldLabel>
                {serviceAccount !== null && (
                  <SavedSetting serviceAccount={serviceAccount} definition={definition} />
                )}
                {serviceAccount === null && (
                  <form.Field name={`settings.${definition.name}`}>
                    {(field) => (
                      <SettingPicker
                        id={field.name}
                        definition={definition}
                        choices={choicesOf(definition, choices)}
                        loading={
                          keyRead.isPending ||
                          (dependentsRead.isPending && definition.dependsOn !== undefined)
                        }
                        waitsFor={dependencyLabelOf(service, definition)}
                        value={field.state.value}
                        invalid={
                          settingRefusal?.setting === definition.name || !field.state.meta.isValid
                        }
                        onChange={(value) => {
                          field.handleChange(value);
                          if (
                            service.accountSettings.some(
                              ({ dependsOn }) => dependsOn === definition.name,
                            )
                          ) {
                            dependentsRead.mutate(definition.name);
                          }
                        }}
                        errors={field.state.meta.errors}
                      />
                    )}
                  </form.Field>
                )}
                {settingRefusal?.setting === definition.name && (
                  <FieldError>{settingRefusal.message}</FieldError>
                )}
              </Field>
            ))}
            {otherRefusal && (
              <Alert variant="destructive">
                <AlertTitle>That didn't work</AlertTitle>
                <AlertDescription>{errorMessage(refusal)}</AlertDescription>
              </Alert>
            )}
            {serviceAccount?.inUse != null && (
              <FieldDescription>{serviceAccount.inUse}</FieldDescription>
            )}
            <DialogFooter>
              {serviceAccount !== null && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    className="sm:mr-auto"
                    disabled={serviceAccount.inUse !== null}
                    onClick={() => setConfirmingRemove(true)}
                  >
                    Remove
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={checkAccount.isPending}
                    onClick={() => checkAccount.mutate(serviceAccount)}
                  >
                    Check
                  </Button>
                </>
              )}
              <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={submitAccount.isPending || keyRead.isPending}>
                {submitLabel}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
        {serviceAccount !== null && (
          <ConfirmDialog
            open={confirmingRemove}
            onOpenChange={setConfirmingRemove}
            title={`Remove ${service.name}?`}
            description="sbx forgets its key and settings. New sandboxes whose recipe names this service then fail to start their app until an account is added again."
            confirmLabel="Remove"
            pending={removeAccount.isPending}
            onConfirm={() => removeAccount.mutate(serviceAccount)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const choicesOf = (
  serviceAccountSettingDefinition: ServiceAccountSettingDefinition,
  readChoices: Readonly<Record<string, ReadonlyArray<ServiceSettingChoice>>> | null,
) => {
  if (serviceAccountSettingDefinition.choices === "fixed") {
    return serviceAccountSettingDefinition.fixed ?? [];
  }
  return readChoices?.[serviceAccountSettingDefinition.name] ?? null;
};

const accountDescriptionOf = (serviceAccountDetails: ServiceAccountDetails) => {
  switch (serviceAccountStatusOf(serviceAccountDetails).label) {
    case "Works":
      return `${serviceAccountDetails.serviceName} accepts the key; sandboxes get their resources with the settings below.`;
    case "Not checked":
      return `sbx couldn't reach ${serviceAccountDetails.serviceName} to check the key yet; Check asks again.`;
    default:
      return "Replace the key, or check it again once it works.";
  }
};

const announceKeyCheck = (serviceAccountDetails: ServiceAccountDetails) => {
  const status = serviceAccountStatusOf(serviceAccountDetails);
  if (status.problem !== null) {
    toast.error(status.problem);
    return;
  }
  if (status.label === "Not checked") {
    toast.warning(
      `${serviceAccountDetails.serviceName} saved, but sbx couldn't reach it to check the key.`,
    );
    return;
  }
  toast.success(`${serviceAccountDetails.serviceName} works`);
};

/** The label of the setting this one's choices need first, if any. */
const dependencyLabelOf = (
  serviceDetails: ServiceDetails,
  serviceAccountSettingDefinition: ServiceAccountSettingDefinition,
) =>
  serviceDetails.accountSettings.find(
    ({ name }) => name === serviceAccountSettingDefinition.dependsOn,
  )?.label ?? null;

/** What the picker shows for "a URL of my own". */
const OTHER_URL = "other-url";

/**
 * A setting's picker; a listed one waits for the key (and the setting it depends on), whose
 * choices it shows. A fixed one that takes a URL of its own offers Other, with an input for it.
 */
function SettingPicker(props: {
  readonly id: string;
  readonly definition: ServiceAccountSettingDefinition;
  readonly choices: ReadonlyArray<ServiceSettingChoice> | null;
  readonly loading: boolean;
  readonly waitsFor: string | null;
  readonly value: string;
  readonly invalid: boolean;
  readonly onChange: (value: string) => void;
  readonly errors: Array<{ message?: string } | undefined>;
}) {
  const [otherChosen, setOtherChosen] = useState(false);
  let placeholder = `Choose a ${props.definition.label.toLowerCase()}`;
  if (props.choices === null) placeholder = "Paste the key first";
  if (props.choices === null && props.waitsFor !== null) {
    placeholder = `Choose the ${props.waitsFor.toLowerCase()} first`;
  }
  if (props.loading) placeholder = "Asking with the key…";
  const choiceItems = (props.choices ?? []).map((choice) => ({
    value: choice.value,
    label: choice.label,
  }));
  if (props.definition.otherUrl === true) {
    choiceItems.push({ value: OTHER_URL, label: "Other: an API URL of its own" });
  }
  let selected: string | null = props.value || null;
  if (otherChosen) selected = OTHER_URL;
  return (
    <>
      <Select
        items={choiceItems}
        value={selected}
        disabled={props.choices === null || props.loading}
        onValueChange={(value) => {
          if (value === null) return;
          setOtherChosen(value === OTHER_URL);
          if (value === OTHER_URL) {
            props.onChange("");
            return;
          }
          props.onChange(value);
        }}
      >
        <SelectTrigger id={props.id} className="w-full" aria-invalid={props.invalid}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {choiceItems.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {otherChosen && (
        <Input
          aria-label={`${props.definition.label} URL`}
          placeholder="https://api.example.com"
          {...IGNORED_BY_PASSWORD_MANAGERS}
          value={props.value}
          aria-invalid={props.invalid}
          onChange={(event) => props.onChange(event.target.value)}
        />
      )}
      <FieldError errors={props.errors} />
    </>
  );
}

/** A saved setting; it can't change while the account has resources, so it is shown, not edited. */
function SavedSetting(props: {
  readonly serviceAccount: ServiceAccountDetails;
  readonly definition: ServiceAccountSettingDefinition;
}) {
  const value = props.serviceAccount.settings[props.definition.name] ?? "";
  const label = props.definition.fixed?.find((choice) => choice.value === value)?.label ?? value;
  return (
    <Input
      id={`settings.${props.definition.name}`}
      value={label}
      readOnly
      disabled
      {...IGNORED_BY_PASSWORD_MANAGERS}
    />
  );
}
