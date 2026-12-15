import { DeviceUserCode } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@sbx/ui/components/card";
import { Field, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";

const DeviceCodeValues = Schema.Struct({ userCode: DeviceUserCode });

export function EnterDeviceCode() {
  const navigate = useNavigate();
  const form = useForm({
    defaultValues: { userCode: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(DeviceCodeValues) },
    onSubmit: ({ value }) => navigate({ to: "/device", search: { user_code: value.userCode } }),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in the sbx CLI</CardTitle>
        <CardDescription>
          Enter the code that <code>sbx login</code> printed in your terminal.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="userCode">Code</FieldLabel>
              <form.Field name="userCode">
                {(field) => (
                  <FieldInput
                    field={field}
                    placeholder="ABCD-EFGH"
                    maxLength={9}
                    autoFocus
                    onChange={(event) => field.handleChange(event.target.value.toUpperCase())}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                  />
                )}
              </form.Field>
            </Field>
            <Field>
              <Button type="submit">Continue</Button>
            </Field>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
