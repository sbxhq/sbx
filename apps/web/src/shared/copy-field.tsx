import { Field, FieldLabel } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import { useId } from "react";

import { CopyButton } from "./copy-button.tsx";

/** A value to paste somewhere else: read-only, selected on focus, with Copy beside it. */
export function CopyField(props: { label: string; value: string }) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
      <div className="flex gap-2">
        <Input
          id={id}
          readOnly
          mono
          value={props.value}
          onFocus={(event) => event.currentTarget.select()}
        />
        <CopyButton value={props.value} />
      </div>
    </Field>
  );
}
