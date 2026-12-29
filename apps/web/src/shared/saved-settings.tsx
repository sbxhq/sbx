import type { AccountSettingDefinition, AccountSettings } from "@sbx/contract";
import { Field, FieldLabel } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";

/** A saved connection's or account's settings, shown as they are, since they can't change. */
export function SavedSettings(props: {
  definitions: ReadonlyArray<AccountSettingDefinition>;
  settings: AccountSettings;
  /** What a setting without a value reads as. */
  unset?: string;
}) {
  return props.definitions.map((definition) => {
    const value = props.settings[definition.name] ?? props.unset ?? "";
    const label = definition.fixed?.find((choice) => choice.value === value)?.label ?? value;
    return (
      <Field key={definition.name}>
        <FieldLabel htmlFor={`setting-${definition.name}`}>{definition.label}</FieldLabel>
        <Input id={`setting-${definition.name}`} readOnly tabIndex={-1} value={label} />
      </Field>
    );
  });
}
