import { AgentAccountKeyRejected, type AgentVendorDetails, ApiKey } from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { ExternalLinkIcon } from "lucide-react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { SecretFieldInput } from "../shared/secret-field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";

const AgentAccountValues = Schema.Struct({ key: ApiKey });

export function AddAgentAccountDialog(props: {
  readonly vendor: AgentVendorDetails;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { vendor } = props;
  const queryClient = useQueryClient();

  const addAgentAccount = useMutation({
    mutationFn: (key: string) =>
      runApi((client) =>
        client.agent.addAgentAccount({
          payload: { vendorId: vendor.id, key: Redacted.make(key) },
        }),
      ),
    onSuccess: () => {
      toast.success(`${vendor.name} added; sbx starts its runner within a minute`);
      props.onOpenChange(false);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["agent-accounts"] }),
  });

  const form = useForm({
    defaultValues: { key: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(AgentAccountValues) },
    onSubmit: ({ value }) => addAgentAccount.mutate(value.key),
  });

  let keyRefusal: string | null = null;
  if (addAgentAccount.error instanceof AgentAccountKeyRejected) {
    keyRefusal = addAgentAccount.error.message;
  }
  const otherFailure = addAgentAccount.error !== null && keyRefusal === null;

  return (
    <Dialog open onOpenChange={props.onOpenChange}>
      <DialogContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <DialogHeader>
              <DialogTitle>Add {vendor.name}</DialogTitle>
              <DialogDescription>
                sbx keeps the {vendor.keyLabel.toLowerCase()} in its secret store and starts{" "}
                {vendor.name}&apos;s runner with it within a minute. Only you see this account.
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="key">{vendor.keyLabel}</FieldLabel>
              <form.Field name="key" listeners={{ onChange: () => addAgentAccount.reset() }}>
                {(field) => (
                  <SecretFieldInput
                    field={field}
                    aria-invalid={keyRefusal !== null || !field.state.meta.isValid}
                  />
                )}
              </form.Field>
              <FieldError>{keyRefusal}</FieldError>
              <FieldDescription>
                {vendor.keyHelp}{" "}
                <a
                  href={vendor.keyUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 underline underline-offset-4"
                >
                  Open {vendor.name}
                  <ExternalLinkIcon className="size-3" />
                </a>
              </FieldDescription>
            </Field>
            {otherFailure && (
              <Alert variant="destructive">
                <AlertTitle>That didn&apos;t work</AlertTitle>
                <AlertDescription>{errorMessage(addAgentAccount.error)}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={addAgentAccount.isPending}>
                Add
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
