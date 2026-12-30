import { type OrganizationId, OrganizationRole } from "@sbx/contract";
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
import { Field, FieldError, FieldLabel } from "@sbx/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { Text } from "@sbx/ui/components/text";
import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { invitationsQuery } from "./invitations-query.ts";
import { assignableRoles, ROLE_DESCRIPTIONS, ROLE_LABELS } from "./roles.ts";
import { emailsIn, InvitedEmails, sendInvitations } from "./send-invitations.ts";

const InviteValues = Schema.Struct({ emails: InvitedEmails, role: OrganizationRole });
const isRole = Schema.is(OrganizationRole);
const INVITED_ROLE: OrganizationRole = "member";

/** Invitations by email; they join with the role picked here. */
export function InviteDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationId: OrganizationId;
  organizationName: string;
  currentRole: OrganizationRole;
  seatNote: string | null;
}) {
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { emails: "", role: INVITED_ROLE },
    validators: { onSubmit: Schema.toStandardSchemaV1(InviteValues) },
    onSubmit: async ({ value }) => {
      setFailure(null);
      const invited = await sendInvitations({
        emails: emailsIn(value.emails),
        role: value.role,
        organizationId: props.organizationId,
      });
      await queryClient.invalidateQueries({
        queryKey: invitationsQuery(props.organizationId).queryKey,
      });
      if (invited.failure !== null) {
        form.setFieldValue("emails", invited.unsent.join(", "));
        setFailure(errorMessage(invited.failure));
        throw invited.failure;
      }
      form.reset();
      props.onOpenChange(false);
    },
  });
  const roles = assignableRoles(props.currentRole).map((role) => ({
    value: role,
    label: ROLE_LABELS[role],
  }));
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="md">
        <form noValidate className="grid gap-4" onSubmit={submitForm(form)}>
          <DialogHeader>
            <DialogTitle>Invite to {props.organizationName}</DialogTitle>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="emails">Emails</FieldLabel>
            <form.Field name="emails">
              {(field) => (
                <FieldInput
                  field={field}
                  inputMode="email"
                  placeholder="ada@acme.dev, sam@acme.dev"
                  autoFocus
                  hint={props.seatNote ?? "Their link works for 48 hours."}
                />
              )}
            </form.Field>
          </Field>
          <form.Field name="role">
            {(field) => (
              <Field>
                <FieldLabel htmlFor="role">Role</FieldLabel>
                <Select
                  items={roles}
                  value={field.state.value}
                  onValueChange={(value) => {
                    if (isRole(value)) field.handleChange(value);
                  }}
                >
                  <SelectTrigger id="role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {roles.map((role) => (
                      <SelectItem key={role.value} value={role.value}>
                        <span className="grid">
                          {role.label}
                          <Text variant="detail">{ROLE_DESCRIPTIONS[role.value]}</Text>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
          </form.Field>
          <FieldError>{failure}</FieldError>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit">
              <BusyLabel>Send invitation</BusyLabel>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
