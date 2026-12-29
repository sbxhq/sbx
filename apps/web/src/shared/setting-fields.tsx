import type { AccountSettingDefinition, AccountSettings, SettingChoice } from "@sbx/contract";
import { Field, FieldError, FieldLabel } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useId } from "react";

import { SettingSelect } from "./setting-select.tsx";

type ListChoices = (
  setting: string,
  accountSettings: AccountSettings,
  signal: AbortSignal,
) => Promise<ReadonlyArray<SettingChoice>>;

/** A listed setting's choices, asked again once the setting it depends on changes. */
const settingChoicesQuery = (
  owner: string,
  accountSettingDefinition: AccountSettingDefinition,
  accountSettings: AccountSettings,
  listChoices: ListChoices,
) => {
  const waitingFor = accountSettingDefinition.dependsOn;
  return queryOptions({
    queryKey: [
      "setting-choices",
      owner,
      accountSettingDefinition.name,
      waitingFor && accountSettings[waitingFor],
    ],
    queryFn: ({ signal }) => listChoices(accountSettingDefinition.name, accountSettings, signal),
    gcTime: 0,
  });
};

/**
 * The settings a connection or service account needs besides its key, picked from their fixed
 * lists or from what the key reaches (`listChoices`), or entered. `owner` (the provider or service)
 * keeps each one's listed choices apart.
 */
export function SettingFields(props: {
  owner: string;
  definitions: ReadonlyArray<AccountSettingDefinition>;
  settings: AccountSettings;
  listChoices: ListChoices;
  onChange: (accountSettings: AccountSettings) => void;
}) {
  return props.definitions.map((definition) => (
    <SettingField
      key={definition.name}
      owner={props.owner}
      definition={definition}
      settings={props.settings}
      listChoices={props.listChoices}
      onChange={(value) => {
        const next = { ...props.settings, [definition.name]: value };
        // A setting picked from another's choices is picked again once that one changes.
        for (const dependent of props.definitions) {
          if (dependent.dependsOn === definition.name) next[dependent.name] = "";
        }
        props.onChange(next);
      }}
    />
  ));
}

function SettingField(props: {
  owner: string;
  definition: AccountSettingDefinition;
  settings: AccountSettings;
  listChoices: ListChoices;
  onChange: (value: string) => void;
}) {
  const { definition, settings } = props;
  const id = useId();
  const waitingFor = definition.dependsOn;
  const ready = waitingFor === undefined || (settings[waitingFor] ?? "") !== "";
  const listed = useQuery({
    ...settingChoicesQuery(props.owner, definition, settings, props.listChoices),
    enabled: definition.choices === "listed" && ready,
  });
  let placeholder = "Pick one";
  if (listed.isFetching) placeholder = "Loading";
  if (!ready) placeholder = "Pick the one above first";
  if (definition.choices === "entered") {
    return (
      <Field>
        <FieldLabel htmlFor={id}>{definition.label}</FieldLabel>
        <Input
          id={id}
          type="url"
          mono
          spellCheck={false}
          placeholder="https://"
          value={settings[definition.name] ?? ""}
          onChange={(event) => props.onChange(event.target.value.trim())}
        />
      </Field>
    );
  }
  return (
    <Field>
      <FieldLabel htmlFor={id}>{definition.label}</FieldLabel>
      <SettingSelect
        id={id}
        items={definition.fixed ?? listed.data ?? []}
        value={settings[definition.name] ?? ""}
        placeholder={placeholder}
        disabled={!ready || listed.isFetching}
        onChange={props.onChange}
      />
      {listed.error !== null && <FieldError>{listed.error.message}</FieldError>}
    </Field>
  );
}
