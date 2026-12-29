import { keyPartIsSecret } from "@sbx/contract";
import { Field, FieldDescription, FieldError, FieldLabel } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import { InputGroup, InputGroupInput } from "@sbx/ui/components/input-group";
import { CheckIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useId, useState } from "react";

import { IGNORED_BY_PASSWORD_MANAGERS } from "./ignored-by-password-managers.ts";
import { RevealToggle } from "./reveal-toggle.tsx";

/**
 * An input per part of a key, most keys have one, and one line under them: the hint, the children,
 * or in its place why the key was refused or that a test found it works, so neither moves the
 * dialog. With no hint and no test, the line shows only for an error.
 */
export function KeyFields(props: {
  keyParts: ReadonlyArray<string>;
  values: ReadonlyArray<string>;
  onChange: (values: ReadonlyArray<string>) => void;
  children?: ReactNode;
  error: string | null;
  /** A test of the key as typed passed. */
  works?: boolean;
}) {
  const id = useId();
  const lineId = `${id}-line`;
  const invalid = props.error !== null;
  const hasHint = props.children !== undefined || props.works !== undefined;
  let describedBy: string | undefined;
  if (invalid || hasHint) describedBy = lineId;
  return (
    <div className="grid gap-3">
      {props.keyParts.map((label, index) => {
        const inputProps = {
          id: `${id}-${index}`,
          mono: true,
          spellCheck: false,
          ...IGNORED_BY_PASSWORD_MANAGERS,
          autoFocus: index === 0,
          "aria-invalid": invalid,
          "aria-describedby": describedBy,
          value: props.values[index] ?? "",
          onChange: (event: { target: { value: string } }) =>
            props.onChange(
              props.keyParts.map((_, each) => {
                if (each === index) return event.target.value;
                return props.values[each] ?? "";
              }),
            ),
        };
        return (
          <Field key={label} data-invalid={invalid}>
            <FieldLabel htmlFor={inputProps.id}>{label}</FieldLabel>
            {keyPartIsSecret(index, props.keyParts.length) && <SecretInput {...inputProps} />}
            {!keyPartIsSecret(index, props.keyParts.length) && <Input {...inputProps} />}
          </Field>
        );
      })}
      {invalid && <FieldError id={lineId}>{props.error}</FieldError>}
      {!invalid && hasHint && (
        <FieldDescription id={lineId} aria-live="polite" className="min-h-5">
          {props.works === true && (
            <span className="inline-flex items-center gap-1 text-success">
              <CheckIcon aria-hidden="true" className="size-4" />
              Key works
            </span>
          )}
          {props.works !== true && props.children}
        </FieldDescription>
      )}
    </div>
  );
}

/** A secret part, hidden until its eye shows it. */
function SecretInput(props: ComponentProps<typeof Input>) {
  const [shown, setShown] = useState(false);
  let type = "password";
  if (shown) type = "text";
  return (
    <InputGroup>
      <InputGroupInput {...props} type={type} data-secret />
      <RevealToggle shown={shown} what="key" onToggle={() => setShown(!shown)} />
    </InputGroup>
  );
}
