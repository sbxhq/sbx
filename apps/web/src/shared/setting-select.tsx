import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";

/** A setting's select, as wide as the settings column. */
export function SettingSelect(props: {
  id: string;
  items: ReadonlyArray<{ value: string; label: string }>;
  value: string;
  disabled?: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      items={props.items}
      value={props.value}
      disabled={props.disabled}
      onValueChange={(value) => {
        if (value !== null) props.onChange(value);
      }}
    >
      <SelectTrigger id={props.id}>
        <SelectValue placeholder={props.placeholder} />
      </SelectTrigger>
      <SelectContent>
        {props.items.map((settingChoice) => (
          <SelectItem key={settingChoice.value} value={settingChoice.value}>
            {settingChoice.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
