import type { OrganizationId } from "@sbx/contract";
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
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { CopyChip } from "../shared/copy-chip.tsx";
import { FieldInput } from "../shared/field-input.tsx";
import { runApi } from "../shared/run-api.ts";
import { submitForm } from "../shared/submit-form.ts";
import { useOpenOwnOrganization } from "./use-open-own-organization.ts";

/**
 * Deletes the team once its name is typed, since nothing in it comes back. The person moves to
 * their own workspace while the team empties.
 */
export function DeleteTeamDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationId: OrganizationId;
  name: string;
  /** When a canceled plan would still run to: deleting the team ends it now. */
  paidUntil: Date | null;
}) {
  const openOwnOrganization = useOpenOwnOrganization();
  const form = useForm({
    defaultValues: { confirmation: "" },
    validators: {
      onSubmitAsync: async ({ value }) => {
        if (value.confirmation.trim() !== props.name) {
          return { fields: { confirmation: "That isn't the team's name." } };
        }
        try {
          await runApi((client) =>
            client.organization.deleteTeam({ params: { organizationId: props.organizationId } }),
          );
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          return { fields: { confirmation: errorMessage(error) } };
        }
        // Opening another organization drops what was cached of the team.
        await openOwnOrganization();
        toast.success(`${props.name} was deleted`);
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
            <DialogTitle>Delete {props.name}</DialogTitle>
            <DialogDescription>
              Everything in it is gone for good.
              {props.paidUntil !== null &&
                ` Its plan ends today, not ${props.paidUntil.toLocaleDateString(undefined, { day: "numeric", month: "long" })}.`}
            </DialogDescription>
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
                  <BusyLabel>Delete team</BusyLabel>
                </Button>
              )}
            </form.Subscribe>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
