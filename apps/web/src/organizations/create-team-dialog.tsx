import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { BillingPeriods, PLAN_NAMES, Plans, TeamName } from "@sbx/contract";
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
import { Field, FieldLabel } from "@sbx/ui/components/field";
import { useForm } from "@tanstack/react-form";
import * as Schema from "effect/Schema";

import { useCurrentAccount } from "../account/use-current-account.ts";
import { priceOf } from "../billing/offer-price.ts";
import { useBilling } from "../billing/use-billing.ts";
import { runApi } from "../shared/run-api.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { submitForm } from "../shared/submit-form.ts";

const TeamValues = Schema.Struct({ name: TeamName });

/** A team exists once its plan is paid: its name here, then the payment page. */
export function CreateTeamDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const billing = useBilling();
  const currentAccount = useCurrentAccount();
  const newTeamOffer = billing.data?.newTeamOffer ?? null;
  const onPro =
    currentAccount.data?.organizations.some((organization) => organization.plan === Plans.Pro) ??
    false;
  let price = "You see the price next.";
  if (newTeamOffer !== null) price = `${priceOf(newTeamOffer)}.`;
  if (onPro) price = `${price} ${PLAN_NAMES[Plans.Pro]} stays separate.`;
  const form = useForm({
    defaultValues: { name: "" },
    validators: { onSubmit: Schema.toStandardSchemaV1(TeamValues) },
    onSubmit: async ({ value }) => {
      const { url } = await runApi((client) =>
        client.billing.startTeamCheckout({
          payload: { name: value.name.trim(), period: BillingPeriods.Month },
        }),
      );
      captureAnalyticsEvent("team checkout started");
      window.location.assign(url);
    },
  });
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent size="md">
        <form noValidate className="grid gap-4" onSubmit={submitForm(form, { leavesPage: true })}>
          <DialogHeader>
            <DialogTitle>Create a team</DialogTitle>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="name">Team name</FieldLabel>
            <form.Field name="name">
              {(field) => (
                <FieldInput
                  field={field}
                  autoComplete="organization"
                  placeholder="Acme"
                  hint={price}
                />
              )}
            </form.Field>
          </Field>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit">
              <BusyLabel>Continue to payment</BusyLabel>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
