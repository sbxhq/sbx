import { Button } from "@sbx/ui/components/button";
import { Field, FieldLabel } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import { useId } from "react";

/**
 * A secret sbx keeps but never shows again: a fixed mask and Replace, which swaps in the inputs
 * for a new one. Nothing is typed until the person asks to replace it, so Save keeps the old one.
 * Its last four characters, when sbx kept them, tell it apart from another key.
 */
export function SavedSecret(props: {
  label: string;
  ending?: string | null;
  onReplace: () => void;
}) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{props.label}</FieldLabel>
      <div className="flex gap-2">
        <Input
          id={id}
          readOnly
          tabIndex={-1}
          mono
          value={`••••••••••••${props.ending ?? "••••"}`}
          aria-description="Saved"
        />
        <Button type="button" variant="outline" onClick={props.onReplace}>
          Replace
        </Button>
      </div>
    </Field>
  );
}
