import { BusyLabel } from "@sbx/ui/components/busy-button";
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
import { Field, FieldGroup, FieldTitle } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";

import { errorMessage } from "../account/auth-client.ts";
import { CopyChip } from "./copy-chip.tsx";
import { FieldInput } from "./field-input.tsx";
import { submitForm } from "./submit-form.ts";

/**
 * Asks for a thing's name before deleting it with everything in it. For what can be made again, or
 * goes alone, `ConfirmDialog` is enough. `onConfirm` leaves the page the dialog is on; if it fails,
 * the reason is under the field.
 */
export function TypeNameDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<unknown>;
}) {
  const form = useForm({
    defaultValues: { confirmation: "" },
    validators: {
      onSubmitAsync: async ({ value }) => {
        if (value.confirmation.trim() !== props.name) {
          return { fields: { confirmation: "That isn't its name." } };
        }
        try {
          await props.onConfirm();
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          return { fields: { confirmation: errorMessage(error) } };
        }
        return undefined;
      },
    },
  });
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) form.reset();
        props.onOpenChange(open);
      }}
    >
      <DialogContent>
        <form noValidate className="grid gap-4" onSubmit={submitForm(form, { leavesPage: true })}>
          <DialogHeader>
            <DialogTitle>{props.title}</DialogTitle>
            <DialogDescription>{props.description}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldTitle>
                <span className="flex flex-wrap items-center gap-1">
                  Type
                  <CopyChip value={props.name} />
                  to confirm
                </span>
              </FieldTitle>
              <form.Field name="confirmation">
                {(field) => (
                  <FieldInput
                    field={field}
                    aria-label={`Type ${props.name} to confirm`}
                    autoComplete="off"
                    autoFocus
                  />
                )}
              </form.Field>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <form.Subscribe selector={(state) => state.values.confirmation.trim() === props.name}>
              {(confirmed) => (
                <Button type="submit" variant="destructive" disabled={!confirmed}>
                  <BusyLabel>{props.confirmLabel}</BusyLabel>
                </Button>
              )}
            </form.Subscribe>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
