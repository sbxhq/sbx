import { TeamName } from "@sbx/contract";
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
import { Field, FieldGroup, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";

const CreateTeamValues = Schema.Struct({ name: TeamName });

export function CreateTeamDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const createTeam = useMutation({
    mutationFn: ({ name }: typeof CreateTeamValues.Type) =>
      runApi((client) => client.organization.createTeam({ payload: { name } })),
    onSuccess: (team) => {
      toast.success(`Created ${team.name}`);
      form.reset();
      props.onOpenChange(false);
      return queryClient.invalidateQueries();
    },
  });
  const form = useForm({
    defaultValues: { name: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(CreateTeamValues) },
    onSubmit: ({ value }) => createTeam.mutate(value),
  });

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent>
        <form noValidate onSubmit={submitForm(form)}>
          <FieldGroup>
            <DialogHeader>
              <DialogTitle>Create a team</DialogTitle>
              <DialogDescription>
                A team is an organization you can invite people to. You switch to it right away.
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="name">Team name</FieldLabel>
              <form.Field name="name">
                {(field) => <FieldInput field={field} placeholder="Acme" />}
              </form.Field>
            </Field>
            {createTeam.isError && (
              <Alert variant="destructive">
                <AlertTitle>Could not create the team</AlertTitle>
                <AlertDescription>{errorMessage(createTeam.error)}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
              <Button type="submit" disabled={createTeam.isPending}>
                Create team
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
