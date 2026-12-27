import { formatUserCode } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@sbx/ui/components/field";
import { Input } from "@sbx/ui/components/input";
import { useNavigate } from "@tanstack/react-router";
import type * as React from "react";
import { useRef, useState } from "react";

import { SignedOutHeading } from "../shared/signed-out-heading.tsx";

const CODE_LENGTH = 8;

const lettersOf = (raw: string) =>
  raw
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]/gu, "")
    .slice(0, CODE_LENGTH);

/** The code `sbx login` prints, typed or pasted; approving it is the next page's. */
export function EnterDeviceCode() {
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const submit = (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (lettersOf(code).length < CODE_LENGTH) {
      setError("The code has 8 letters, like WDJB-MJHT.");
      input.current?.focus();
      return;
    }
    void navigate({ to: "/device", search: { user_code: lettersOf(code) } });
  };
  return (
    <form noValidate className="grid gap-6" onSubmit={submit}>
      <SignedOutHeading title="Sign in the sbx CLI">
        Enter the code your terminal shows.
      </SignedOutHeading>
      <Field data-invalid={error !== null}>
        <FieldLabel htmlFor="user-code">Code</FieldLabel>
        <Input
          id="user-code"
          ref={input}
          value={code}
          autoFocus
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="XXXX-XXXX"
          aria-invalid={error !== null}
          aria-describedby="user-code-line"
          variant="code"
          className="h-12 text-center"
          onChange={(event) => {
            setCode(formatUserCode(lettersOf(event.target.value)));
            setError(null);
          }}
        />
        {error !== null && <FieldError id="user-code-line">{error}</FieldError>}
        {error === null && (
          <FieldDescription id="user-code-line" className="min-h-5"></FieldDescription>
        )}
      </Field>
      <Button type="submit" className="w-full">
        Continue
      </Button>
    </form>
  );
}
