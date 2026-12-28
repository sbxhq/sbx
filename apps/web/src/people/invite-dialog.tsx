import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { EmailAddress, type OrganizationId, OrganizationRole } from "@sbx/contract";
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

import { authCall, authClient, errorMessage } from "../account/auth-client.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";
import { invitationsQuery } from "./invitations-query.ts";
import { assignableRoles, ROLE_DESCRIPTIONS, ROLE_LABELS } from "./roles.ts";

const InviteValues = Schema.Struct({ email: EmailAddress, role: OrganizationRole });
const isRole = Schema.is(OrganizationRole);
const INVITED_ROLE: OrganizationRole = "member";

/** An invitation by email; they join with the role picked here. */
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
    defaultValues: { email: "", role: INVITED_ROLE },
    validators: { onSubmit: Schema.toStandardSchemaV1(InviteValues) },
    onSubmit: async ({ value }) => {
      setFailure(null);
      try {
        await authCall(
          authClient.organization.inviteMember({
            email: value.email.trim(),
            role: value.role,
            organizationId: props.organizationId,
          }),
        );
      } catch (error) {
        if (error instanceof Error) setFailure(errorMessage(error));
        throw error;
      }
      captureAnalyticsEvent("teammate invited", { role: value.role });
      await queryClient.invalidateQueries({
        queryKey: invitationsQuery(props.organizationId).queryKey,
      });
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
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <form.Field name="email">
              {(field) => (
                <FieldInput
                  field={field}
                  type="email"
                  autoFocus
                  hint={props.seatNote ?? "Their link works for 7 days."}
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
