import { EmailAddress, type OrganizationId } from "@sbx/contract";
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
  DialogTrigger,
} from "@sbx/ui/components/dialog";
import { Field, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { UserPlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";

const InviteValues = Schema.Struct({ email: EmailAddress });

export function InviteDialog({ organizationId }: { organizationId: OrganizationId }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const inviteMember = useMutation({
    mutationFn: ({ email }: typeof InviteValues.Type) =>
      authCall(
        authClient.organization.inviteMember({
          email: email.trim(),
          role: "owner",
          organizationId,
        }),
      ),
    onSuccess: (invitation) => {
      toast.success(`Invitation sent to ${invitation.email}`);
      form.reset();
      setOpen(false);
      return queryClient.invalidateQueries({ queryKey: ["invitations"] });
    },
  });
  const form = useForm({
    defaultValues: { email: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(InviteValues) },
    onSubmit: ({ value }) => inviteMember.mutate(value),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>
        <UserPlusIcon />
        Invite
      </DialogTrigger>
      <DialogContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <DialogHeader>
              <DialogTitle>Invite by email</DialogTitle>
              <DialogDescription>
                They get an email with a link, sign up or sign in with that address, and accept.
                Everyone in the organization can do everything.
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <form.Field name="email">
                {(field) => (
                  <FieldInput field={field} type="email" placeholder="name@example.com" />
                )}
              </form.Field>
            </Field>
            {inviteMember.isError && (
              <Alert variant="destructive">
                <AlertTitle>Could not send the invitation</AlertTitle>
                <AlertDescription>{errorMessage(inviteMember.error)}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={inviteMember.isPending}>
                Send invitation
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
