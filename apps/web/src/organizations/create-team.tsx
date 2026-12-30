import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { BillingPeriods, PLAN_NAMES, Plans, TeamName } from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Field, FieldError, FieldLabel } from "@sbx/ui/components/field";
import { Text } from "@sbx/ui/components/text";
import { useForm } from "@tanstack/react-form";
import { useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { use, useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { priceOf } from "../billing/offer-price.ts";
import { openCheckout, withStartLimit } from "../billing/checkout.ts";
import { useBilling } from "../billing/use-billing.ts";
import { FieldInput } from "../shared/field-input.tsx";
import { runApi } from "../shared/run-api.ts";
import { submitForm } from "../shared/submit-form.ts";
import { NewTeamColumn } from "./new-team-column.tsx";
import { forgetTeamName, keepTeamName, keptTeamName } from "./kept-team-name.ts";
import { NewTeam } from "./new-team.ts";

const TeamValues = Schema.Struct({ name: TeamName });

/**
 * A team exists once its plan is paid: its name here, then the checkout on the payment provider's
 * page, which comes back here unpaid, or to the team's own page paid.
 */
export function CreateTeam() {
  const router = useRouter();
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  const billing = useBilling();
  const currentAccount = useCurrentAccount();
  const { setName } = use(NewTeam);
  const [failure, setFailure] = useState<string | null>(null);
  const newTeamOffer = billing.data?.newTeamOffer ?? null;
  const onPro =
    currentAccount.data?.organizations.some((organization) => organization.plan === Plans.Pro) ??
    false;
  let hint = "";
  if (onPro) hint = `${PLAN_NAMES[Plans.Pro]} stays separate.`;
  // The order beside the form is hidden on a phone.
  const price = newTeamOffer !== null && (
    <Text render={<p />} className="lg:hidden">
      {PLAN_NAMES[Plans.Team]}, {priceOf(newTeamOffer)}
    </Text>
  );
  const form = useForm({
    defaultValues: { name: keptTeamName() },
    validators: { onSubmit: Schema.toStandardSchemaV1(TeamValues) },
    onSubmit: async ({ value }) => {
      setFailure(null);
      const name = value.name.trim();
      const { url } = await runApi((client) =>
        withStartLimit(
          client.billing.startTeamCheckout({ payload: { name, period: BillingPeriods.Month } }),
        ),
      ).catch((error: Error) => {
        setFailure(errorMessage(error));
        throw error;
      });
      captureAnalyticsEvent("team checkout started");
      keepTeamName(name);
      await openCheckout(url);
    },
  });
  const cancel = () => {
    forgetTeamName();
    if (canGoBack) {
      router.history.back();
      return;
    }
    void navigate({ to: "/" });
  };
  return (
    <NewTeamColumn title="Create a team">
      {price}
      <form noValidate className="grid gap-8" onSubmit={submitForm(form)}>
        <Field>
          <FieldLabel htmlFor="name">Team name</FieldLabel>
          <form.Field name="name" listeners={{ onChange: ({ value }) => setName(value) }}>
            {(field) => (
              <FieldInput
                field={field}
                autoComplete="organization"
                placeholder="Acme"
                hint={hint}
                autoFocus
              />
            )}
          </form.Field>
        </Field>
        {failure !== null && <FieldError>{failure}</FieldError>}
        <div className="flex items-center justify-between gap-3">
          <Button type="button" variant="outline" onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit">
            <BusyLabel>Continue to payment</BusyLabel>
          </Button>
        </div>
      </form>
    </NewTeamColumn>
  );
}
