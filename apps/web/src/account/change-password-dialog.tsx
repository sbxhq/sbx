import { EnteredPassword, NewPassword } from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sbx/ui/components/dialog";
import { Field, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import * as Schema from "effect/Schema";
import { toast } from "sonner";

import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { authCall, authClient, errorMessage } from "./auth-client.ts";

const PasswordValues = Schema.Struct({
  currentPassword: EnteredPassword,
  newPassword: NewPassword,
});

/** A new password for someone who knows theirs; it signs them out everywhere else. */
export function ChangePasswordDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const form = useForm({
    defaultValues: { currentPassword: "", newPassword: "" },
    validators: {
      onSubmit: Schema.toStandardSchemaV1(PasswordValues),
      onSubmitAsync: async ({ value }) => {
        try {
          await authCall(authClient.changePassword({ ...value, revokeOtherSessions: true }));
          return undefined;
        } catch (error) {
          if (error instanceof Error) return { fields: { currentPassword: errorMessage(error) } };
          throw error;
        }
      },
    },
    onSubmit: () => {
      toast.success("Password changed");
      props.onOpenChange(false);
      form.reset();
    },
  });
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="md">
        <form noValidate className="grid gap-4" onSubmit={submitForm(form)}>
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="currentPassword">Current password</FieldLabel>
              <form.Field name="currentPassword">
                {(field) => (
                  <FieldInput
                    field={field}
                    type="password"
                    autoComplete="current-password"
                    autoFocus
                  />
                )}
              </form.Field>
            </Field>
            <Field>
              <FieldLabel htmlFor="newPassword">New password</FieldLabel>
              <form.Field name="newPassword">
                {(field) => (
                  <FieldInput
                    field={field}
                    type="password"
                    autoComplete="new-password"
                    hint="At least 8 characters. Signs you out everywhere else."
                  />
                )}
              </form.Field>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit">
              <BusyLabel>Change password</BusyLabel>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
