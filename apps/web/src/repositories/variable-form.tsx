import {
  dotenvVariablesOf,
  EnvName,
  type RepositoryId,
  type RepositoryVariableDetails,
  RepositoryVariableType,
  RepositoryVariableTypes,
  RepositoryVariableValue,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import { Card, CardContent, CardFooter } from "@sbx/ui/components/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@sbx/ui/components/field";
import { RadioGroup, RadioGroupItem } from "@sbx/ui/components/radio-group";
import { Separator } from "@sbx/ui/components/separator";
import { Textarea } from "@sbx/ui/components/textarea";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { CircleMinusIcon, CirclePlusIcon, FileTextIcon } from "lucide-react";
import type * as React from "react";
import { useRef } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";

const VariableValues = Schema.Struct({
  variables: Schema.mutable(
    Schema.Array(
      Schema.Struct({ key: Schema.String, name: EnvName, value: RepositoryVariableValue }),
    ),
  ),
  type: RepositoryVariableType,
});

/** `key` tells React the rows apart, since a removed one shifts the rest. */
type VariableRow = (typeof VariableValues.Type)["variables"][number];

const rowOf = (name: string, value: string): VariableRow => ({
  key: crypto.randomUUID(),
  name,
  value,
});

const defaultValuesOf = (
  editedVariable: RepositoryVariableDetails | undefined,
): { variables: Array<VariableRow>; type: RepositoryVariableType } => {
  if (editedVariable === undefined) {
    return { variables: [rowOf("", "")], type: RepositoryVariableTypes.Secret };
  }
  return {
    variables: [rowOf(editedVariable.name, editedVariable.value ?? "")],
    type: editedVariable.type,
  };
};

const valuePlaceholderOf = (editedVariable: RepositoryVariableDetails | undefined) => {
  if (editedVariable?.type === RepositoryVariableTypes.Secret) return "The new value";
  return "Value";
};

const TYPE_CHOICES = [
  { type: RepositoryVariableTypes.Secret, title: "Secret" },
  { type: RepositoryVariableTypes.Config, title: "Config" },
] as const;

const typeDescriptionOf = (repositoryVariableType: RepositoryVariableType) => {
  if (repositoryVariableType === RepositoryVariableTypes.Secret) {
    return "For keys, tokens and passwords. Sandboxes get it; nobody can read it here after saving.";
  }
  return "For settings you may want to check later. Members can read it here.";
};

export function VariableForm(props: {
  readonly repositoryId: RepositoryId;
  readonly editedVariable?: RepositoryVariableDetails;
  readonly onSaved?: () => void;
}) {
  const { repositoryId, editedVariable } = props;
  const queryClient = useQueryClient();
  const dotenvFile = useRef<HTMLInputElement>(null);
  const importRepositoryVariables = useMutation({
    mutationFn: ({ variables, type }: typeof VariableValues.Type) =>
      runApi((client) =>
        client.repositoryVariable.importRepositoryVariables({
          params: { repositoryId },
          payload: {
            variables: variables.map(({ name, value }) => ({
              name,
              value: Redacted.make(value),
            })),
            type,
          },
        }),
      ),
    onSuccess: (savedVariables) => {
      toast.success(
        `Saved ${savedVariables.map(({ name }) => name).join(", ")}. Sandboxes get the new values when they next start or restart.`,
      );
      form.reset(defaultValuesOf(editedVariable));
      props.onSaved?.();
      return queryClient.invalidateQueries({ queryKey: ["repository-variables", repositoryId] });
    },
  });
  const form = useForm({
    defaultValues: defaultValuesOf(editedVariable),
    validators: { onSubmit: Schema.toStandardSchemaV1(VariableValues) },
    onSubmit: ({ value }) => importRepositoryVariables.mutate(value),
  });

  const fillFromDotenv = (dotenv: string) => {
    const dotenvVariables = dotenvVariablesOf(dotenv);
    if (Result.isFailure(dotenvVariables)) {
      const { line, message } = dotenvVariables.failure;
      toast.error(`Line ${line} of the .env: ${message}`);
      return;
    }
    if (dotenvVariables.success.length === 0) {
      toast.error("The .env sets no variables.");
      return;
    }
    form.setFieldValue(
      "variables",
      dotenvVariables.success.map(({ name, value }) => rowOf(name, value)),
    );
  };

  const pasteDotenv = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    if (!pasted.includes("=")) return;
    event.preventDefault();
    fillFromDotenv(pasted);
  };

  const importDotenvFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const [file] = event.target.files ?? [];
    event.target.value = "";
    if (file === undefined) return;
    fillFromDotenv(await file.text());
  };

  const typeSection = (
    <form.Field name="type">
      {(typeField) => (
        <FieldSet>
          <FieldLegend variant="label">Type</FieldLegend>
          <FieldDescription>{typeDescriptionOf(typeField.state.value)}</FieldDescription>
          <RadioGroup
            value={typeField.state.value}
            onValueChange={(type) => {
              if (Schema.is(RepositoryVariableType)(type)) typeField.handleChange(type);
            }}
            className="flex"
          >
            {TYPE_CHOICES.map((typeChoice) => (
              <div key={typeChoice.type} className="pr-4">
                <Field orientation="horizontal">
                  <RadioGroupItem value={typeChoice.type} id={`type-${typeChoice.type}`} />
                  <FieldLabel htmlFor={`type-${typeChoice.type}`}>{typeChoice.title}</FieldLabel>
                </Field>
              </div>
            ))}
          </RadioGroup>
        </FieldSet>
      )}
    </form.Field>
  );

  const variableFields = (
    <form.Field name="variables" mode="array">
      {(variablesField) => (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2 pr-9">
            <FieldTitle className="flex-1">Key</FieldTitle>
            <FieldTitle className="flex-1">Value</FieldTitle>
          </div>
          {variablesField.state.value.map((variableRow, index) => (
            <div key={variableRow.key} className="flex items-start gap-2">
              <Field className="flex-1">
                <FieldLabel htmlFor={`variables[${index}].name`} className="sr-only">
                  Key
                </FieldLabel>
                <form.Field name={`variables[${index}].name`}>
                  {(nameField) => (
                    <FieldInput
                      field={nameField}
                      placeholder="e.g. CLIENT_KEY"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={editedVariable !== undefined}
                      onPaste={pasteDotenv}
                    />
                  )}
                </form.Field>
              </Field>
              <Field className="flex-1">
                <FieldLabel htmlFor={`variables[${index}].value`} className="sr-only">
                  Value
                </FieldLabel>
                <form.Field name={`variables[${index}].value`}>
                  {(valueField) => (
                    <>
                      <Textarea
                        id={valueField.name}
                        name={valueField.name}
                        size="line"
                        rows={1}
                        placeholder={valuePlaceholderOf(editedVariable)}
                        value={valueField.state.value}
                        onBlur={valueField.handleBlur}
                        onChange={(event) => valueField.handleChange(event.target.value)}
                        aria-invalid={!valueField.state.meta.isValid}
                        spellCheck={false}
                      />
                      <FieldError errors={valueField.state.meta.errors} />
                    </>
                  )}
                </form.Field>
              </Field>
              {editedVariable === undefined && (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="Remove this row"
                  disabled={variablesField.state.value.length === 1}
                  onClick={() => variablesField.removeValue(index)}
                >
                  <CircleMinusIcon />
                </Button>
              )}
            </div>
          ))}
          {editedVariable === undefined && (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => variablesField.pushValue(rowOf("", ""))}
              >
                <CirclePlusIcon />
                Add Another
              </Button>
            </div>
          )}
        </div>
      )}
    </form.Field>
  );

  const saveFailure = importRepositoryVariables.isError && (
    <Alert variant="destructive">
      <AlertTitle>Could not save</AlertTitle>
      <AlertDescription>{errorMessage(importRepositoryVariables.error)}</AlertDescription>
    </Alert>
  );

  const saveButton = (
    <Button type="submit" disabled={importRepositoryVariables.isPending}>
      Save
    </Button>
  );

  if (editedVariable !== undefined) {
    return (
      <form noValidate onSubmit={submitForm(form)}>
        <FieldGroup>
          {variableFields}
          {typeSection}
          {saveFailure}
          <div className="flex justify-end">{saveButton}</div>
        </FieldGroup>
      </form>
    );
  }

  return (
    <form noValidate onSubmit={submitForm(form)}>
      <Card>
        <CardContent>
          <FieldGroup>
            {typeSection}
            <Separator />
            {variableFields}
            {saveFailure}
          </FieldGroup>
        </CardContent>
        <CardFooter variant="bar">
          <div className="flex flex-1 items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => dotenvFile.current?.click()}
            >
              <FileTextIcon />
              Import .env
            </Button>
            <input
              ref={dotenvFile}
              type="file"
              className="hidden"
              onChange={(event) => void importDotenvFile(event)}
            />
            <FieldDescription>or paste the .env contents into a key</FieldDescription>
            <div className="ml-auto">{saveButton}</div>
          </div>
        </CardFooter>
      </Card>
    </form>
  );
}
