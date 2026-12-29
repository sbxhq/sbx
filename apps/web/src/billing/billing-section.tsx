import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  BillingPeriods,
  type BillingOverview,
  type CurrentSubscription,
  type Plan,
  type PlanChoice,
  type PlanOffer,
  PLAN_LIMITS,
  PLAN_NAMES,
  PlanFeature,
  Plans,
} from "@sbx/contract";
import { BusyButton } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { Meter } from "@sbx/ui/components/meter";
import { Spinner } from "@sbx/ui/components/spinner";
import { Tray, TrayRow, TrayRowText } from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { useQueryClient } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { useCurrentAccount } from "../account/use-current-account.ts";
import { CreateTeamDialog } from "../organizations/create-team-dialog.tsx";
import { runApi } from "../shared/run-api.ts";
import { termsUrl } from "../shared/legal-links.ts";
import { RetryButton } from "../shared/retry-button.tsx";
import { RowMessage } from "../shared/row-message.tsx";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";
import { billingQuery, stoppedConfirming, useBilling } from "./use-billing.ts";

const money = (amount: number, currency: string) => {
  let digits = 2;
  if (amount % 100 === 0) digits = 0;
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount / 100);
};

const perOf = (planOffer: PlanOffer) => {
  if (planOffer.period === BillingPeriods.Year) return "a year";
  return "a month";
};

/** What a plan that pays per seat adds to its price. */
const seatPriceOf = ({ seats, currency }: PlanOffer) => {
  if (seats === null) return "";
  const each = `${money(seats.amount, currency)} a person`;
  if (seats.included === 0) return `, plus ${each}`;
  return ` for ${seats.included}, then ${each}`;
};

const dayOf = (date: Date) => date.toLocaleDateString(undefined, { day: "numeric", month: "long" });

const renewalOf = (currentSubscription: CurrentSubscription) => {
  const day = dayOf(currentSubscription.currentPeriodEnd);
  if (currentSubscription.cancelAtPeriodEnd)
    return `Ends on ${day}, then ${PLAN_NAMES[Plans.Free]}`;
  if (currentSubscription.status === "trialing") return `Trial until ${day}`;
  if (currentSubscription.seats !== null)
    return `Renews on ${day} for ${currentSubscription.seats} seats`;
  return `Renews on ${day}`;
};

const FEATURE_NAMES: { readonly [Name in PlanFeature]: string } = {
  privatePreviews: "Private previews",
  pullRequestSandboxes: "Pull request sandboxes",
  codingAgents: "Coding agents",
};

const additionsOf = (plan: Plan) => [
  `${PLAN_LIMITS[plan].runningSandboxes} running sandboxes`,
  ...PlanFeature.literals
    .filter((feature) => PLAN_LIMITS[plan][feature] && !PLAN_LIMITS[Plans.Free][feature])
    .map((feature) => FEATURE_NAMES[feature]),
];

/** The plan as its limits, each a bar, then renewing it and the way up. Only for who pays. */
export function BillingSection() {
  const { checkout } = useSearch({ from: "/_signed-in/$slug/settings/$section" });
  const billing = useBilling({ awaitingSubscription: checkout === "succeeded" });
  const currentAccount = useCurrentAccount();
  const personal = currentAccount.data?.currentOrganization.personal ?? true;
  let heading = "Plan";
  if (billing.data !== undefined) heading = `${PLAN_NAMES[billing.data.plan]} plan`;
  return (
    <Section>
      <SectionHeader title={heading} hideTitle />
      <Tray aria-label="Plan">
        {billing.isPending && (
          <SkeletonRows count={2}>
            <TrayRowText title="Running sandboxes" detail="1 of 1" />
          </SkeletonRows>
        )}
        {billing.isError && (
          <RowMessage alert title="Couldn't load your plan" detail={errorMessage(billing.error)}>
            <RetryButton onRetry={() => billing.refetch()} />
          </RowMessage>
        )}
        {billing.data !== undefined && (
          <PlanRows
            overview={billing.data}
            personal={personal}
            confirming={checkout === "succeeded" && billing.data.subscription === null}
            stoppedConfirming={stoppedConfirming(billing.dataUpdatedAt)}
            onRetry={() => billing.refetch()}
          />
        )}
      </Tray>
    </Section>
  );
}

function PlanRows(props: {
  overview: BillingOverview;
  personal: boolean;
  confirming: boolean;
  /** sbx stopped reading while it confirms, so a retry reads again. */
  stoppedConfirming: boolean;
  onRetry: () => Promise<unknown>;
}) {
  const { plan, limits, usage, subscription, offers } = props.overview;
  let offeredPlan: PlanChoice["plan"] = Plans.Team;
  if (props.personal) offeredPlan = Plans.Pro;
  const offer = offers.find(
    (each) => each.plan === subscription?.plan && each.period === subscription.period,
  );
  return (
    <>
      {props.confirming && props.stoppedConfirming && (
        <RowMessage title="Your payment is still processing">
          <RetryButton onRetry={props.onRetry} />
        </RowMessage>
      )}
      {props.confirming && !props.stoppedConfirming && (
        <TrayRow role="status">
          <Spinner />
          <TrayRowText title="Checking your payment" className="flex-1" />
        </TrayRow>
      )}
      {plan === Plans.Team && subscription !== null && subscription.seats !== null && (
        <UsageRow label="Seats" used={usage.seats} limit={subscription.seats} paid />
      )}
      <UsageRow
        label="Running sandboxes"
        used={usage.runningSandboxes}
        limit={limits.runningSandboxes}
      />
      <UsageRow label="Repositories" used={usage.repositories} limit={limits.repositories} />
      {subscription !== null && (
        <TrayRow className="flex-wrap">
          <TrayRowText
            title={renewalOf(subscription)}
            detail={offer !== undefined && `${money(offer.amount, offer.currency)} ${perOf(offer)}`}
            className="min-w-48 flex-1"
          />
          <ManageBillingButton />
        </TrayRow>
      )}
      {plan === Plans.Free && !props.personal && (
        <TrayRow className="flex-wrap">
          <TrayRowText title="Payment method and invoices" className="min-w-48 flex-1" />
          <ManageBillingButton />
        </TrayRow>
      )}
      {plan === Plans.Free && (
        <PaidPlanOffer plan={offeredPlan} offers={offers} disabled={props.confirming} />
      )}
      {props.personal && <TeamOffer />}
    </>
  );
}

function ManageBillingButton() {
  return (
    <BusyButton
      variant="outline"
      leavesPage
      onAction={() =>
        runApi((client) => client.billing.openBillingPortal()).then(({ url }) => {
          captureAnalyticsEvent("billing portal opened");
          window.location.assign(url);
        })
      }
    >
      Manage billing
    </BusyButton>
  );
}

/** A limit as a count and a bar; full turns the bar the warning color, but not paid seats. */
function UsageRow(props: { label: string; used: number; limit: number | null; paid?: boolean }) {
  let count = `${props.used} of ${props.limit}`;
  if (props.limit === null) count = `${props.used}, no limit`;
  return (
    <TrayRow variant="stacked">
      <span className="flex items-center justify-between gap-3">
        <Text variant="title">{props.label}</Text>
        <span className="text-muted-foreground tabular-nums">{count}</span>
      </span>
      {props.limit !== null && (
        <Meter
          aria-label={props.label}
          value={props.used}
          max={props.limit}
          warnWhenFull={props.paid !== true}
        />
      )}
    </TrayRow>
  );
}

function PaidPlanOffer(props: {
  plan: PlanChoice["plan"];
  offers: ReadonlyArray<PlanOffer>;
  disabled: boolean;
}) {
  const queryClient = useQueryClient();
  const monthly = props.offers.find(
    (each) => each.plan === props.plan && each.period === BillingPeriods.Month,
  );
  const yearly = props.offers.find(
    (each) => each.plan === props.plan && each.period === BillingPeriods.Year,
  );
  const checkout = (planChoice: PlanChoice) =>
    runApi((client) => client.billing.startCheckout({ payload: planChoice })).then(
      ({ url }) => {
        captureAnalyticsEvent("checkout started", {
          plan: planChoice.plan,
          period: planChoice.period,
        });
        window.location.assign(url);
      },
      async (error: Error) => {
        await queryClient.invalidateQueries({ queryKey: billingQuery.queryKey });
        throw error;
      },
    );
  return (
    <TrayRow variant="panel">
      <span className="grid gap-1">
        <span className="flex items-baseline gap-2">
          <Text variant="title">{PLAN_NAMES[props.plan]}</Text>
          {monthly !== undefined && (
            <span className="text-muted-foreground tabular-nums">
              {money(monthly.amount, monthly.currency)} a month{seatPriceOf(monthly)}
            </span>
          )}
        </span>
      </span>
      <ul className="grid gap-2" aria-label={`What ${PLAN_NAMES[props.plan]} adds`}>
        {additionsOf(props.plan).map((addition) => (
          <li key={addition} className="flex items-center gap-2 text-foreground">
            <CheckIcon aria-hidden="true" className="size-4 text-muted-foreground" />
            {addition}
          </li>
        ))}
      </ul>
      <span className="flex flex-wrap items-center gap-2">
        <BusyButton
          leavesPage
          disabled={props.disabled || monthly === undefined}
          onAction={() => checkout({ plan: props.plan, period: BillingPeriods.Month })}
        >
          Upgrade to {PLAN_NAMES[props.plan]}
        </BusyButton>
        {yearly !== undefined && (
          <BusyButton
            variant="ghost"
            leavesPage
            disabled={props.disabled}
            onAction={() => checkout({ plan: props.plan, period: BillingPeriods.Year })}
          >
            <span className="tabular-nums">
              Pay yearly, {money(yearly.amount, yearly.currency)}
            </span>
          </BusyButton>
        )}
      </span>
      <Text variant="detail">
        By upgrading you agree to the{" "}
        <a href={termsUrl} className="ix-link">
          Terms of service
        </a>
        . You pay on our reseller&apos;s checkout, under its terms.
      </Text>
    </TrayRow>
  );
}

function TeamOffer() {
  const [creating, setCreating] = useState(false);
  return (
    <TrayRow className="flex-wrap">
      <TrayRowText
        title="Working with others?"
        detail={`${PLAN_LIMITS.team.runningSandboxes} sandboxes at once, paid per person.`}
        className="min-w-48 flex-1"
      />
      <Button variant="outline" onClick={() => setCreating(true)}>
        Create a team
      </Button>
      <CreateTeamDialog open={creating} onOpenChange={setCreating} />
    </TrayRow>
  );
}
