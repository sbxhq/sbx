import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@sbx/ui/components/input-group";
import { FieldError } from "@sbx/ui/components/field";
import { CheckIcon } from "lucide-react";
import type * as React from "react";
import { useRef, useState } from "react";

/**
 * A text setting that saves when you leave the field or press Enter, as the repository's settings
 * save when picked; Escape puts it back. `onSave` gets what was entered, trimmed, when it changed;
 * when it fails, what was entered stays, with the reason under the field, until it is edited. Its
 * state shows inside the field, so nothing moves while it saves.
 */
export function SavingInput<Saved>(props: {
  id: string;
  value: string;
  onSave: (entered: string) => Promise<Saved>;
  disabled?: boolean;
  autoComplete?: string;
}) {
  const [entered, setEntered] = useState(props.value);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<{ entered: string; message: string } | null>(null);
  // What the field showed when it was last in step with the saved value. A value saved elsewhere
  // (another tab, or the server normalizing what was entered) replaces it unless it was edited.
  const [seededFrom, setSeededFrom] = useState(props.value);
  if (props.value !== seededFrom && entered === seededFrom && !saving) {
    setSeededFrom(props.value);
    setEntered(props.value);
  }
  // Escape blurs too; this keeps that blur from saving what it put back.
  const cancelled = useRef(false);
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setEntered(props.value);
      setFailure(null);
      return;
    }
    const trimmed = entered.trim();
    if (trimmed === "" || trimmed === props.value) {
      setEntered(props.value);
      setFailure(null);
      return;
    }
    // Leaving the field again without changing what failed doesn't ask again.
    if (trimmed === failure?.entered) return;
    setEntered(trimmed);
    setSaving(true);
    props.onSave(trimmed).then(
      () => {
        setSaving(false);
        setSaved(true);
        setSeededFrom(trimmed);
      },
      (error: Error | undefined) => {
        setSaving(false);
        setFailure({ entered: trimmed, message: error?.message || "Couldn't save it. Try again." });
      },
    );
  };
  let state: React.ReactNode = null;
  if (saving) state = "Saving…";
  if (saved && !saving) {
    state = (
      <>
        <CheckIcon aria-hidden="true" />
        Saved
      </>
    );
  }
  const failureId = `${props.id}-failure`;
  let describedBy: string | undefined;
  if (failure !== null) describedBy = failureId;
  return (
    <div className="grid w-full gap-1.5">
      <InputGroup>
        <InputGroupInput
          id={props.id}
          autoComplete={props.autoComplete}
          spellCheck={false}
          value={entered}
          aria-invalid={failure !== null}
          aria-describedby={describedBy}
          disabled={props.disabled === true || saving}
          onChange={(event) => {
            setEntered(event.target.value);
            setSaved(false);
            setFailure(null);
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              cancelled.current = true;
              event.currentTarget.blur();
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText aria-live="polite">{state}</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
      {failure !== null && <FieldError id={failureId}>{failure.message}</FieldError>}
    </div>
  );
}
