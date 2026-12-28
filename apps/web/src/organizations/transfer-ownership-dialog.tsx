import { type OrganizationId, UserId } from "@sbx/contract";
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
import { Field, FieldError, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { currentAccountQuery } from "../account/use-current-account.ts";
import { membersQuery } from "../people/use-members.ts";
import { runApi } from "../shared/run-api.ts";
import { SettingSelect } from "../shared/setting-select.tsx";
import { submitForm } from "../shared/submit-form.ts";

const isUserId = Schema.is(UserId);

/** Hands the team to another member, who becomes its owner; the person handing over stays an admin. */
export function TransferOwnershipDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationId: OrganizationId;
  others: ReadonlyArray<{ userId: string; name: string }>;
}) {
  const queryClient = useQueryClient();
  const form = useForm({
    defaultValues: { userId: "" },
    validators: {
      onSubmitAsync: async ({ value }) => {
        const newOwner = props.others.find((other) => other.userId === value.userId);
        if (newOwner === undefined || !isUserId(value.userId)) {
          return { fields: { userId: "Pick who becomes the owner." } };
        }
        const userId = value.userId;
        try {
          await runApi((client) =>
            client.organization.transferOwnership({
              params: { organizationId: props.organizationId },
              payload: { userId },
            }),
          );
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          return { fields: { userId: errorMessage(error) } };
        }
        await queryClient.invalidateQueries({ queryKey: currentAccountQuery.queryKey });
        await queryClient.invalidateQueries({
          queryKey: membersQuery(props.organizationId).queryKey,
        });
        toast.success(`${newOwner.name} owns the team now`);
        props.onOpenChange(false);
        form.reset();
        return undefined;
      },
    },
  });
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <form noValidate className="grid gap-4" onSubmit={submitForm(form)}>
          <DialogHeader>
            <DialogTitle>Transfer ownership</DialogTitle>
            <DialogDescription>
              They can manage billing, owners and the team itself. You stay on as an admin.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="new-owner">New owner</FieldLabel>
              <form.Field name="userId">
                {(field) => (
                  <>
                    <SettingSelect
                      id="new-owner"
                      placeholder="Pick a member"
                      items={props.others.map((other) => ({
                        value: other.userId,
                        label: other.name,
                      }))}
                      value={field.state.value}
                      onChange={field.handleChange}
                    />
                    {!field.state.meta.isValid && (
                      <FieldError>{field.state.meta.errors[0]}</FieldError>
                    )}
                  </>
                )}
              </form.Field>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit">
              <BusyLabel>Transfer ownership</BusyLabel>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
