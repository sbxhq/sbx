import {
  type BillingOverview,
  type BillingPeriod,
  BillingPeriods,
  type CurrentSubscription,
  type PlanChoice,
  type PlanOffer,
  PLAN_NAMES,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Button } from "@sbx/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@sbx/ui/components/card";
import { Progress, ProgressLabel, ProgressValue } from "@sbx/ui/components/progress";
import { Spinner } from "@sbx/ui/components/spinner";
import { Tabs, TabsList, TabsTrigger } from "@sbx/ui/components/tabs";
import { useMutation } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { PlanOfferCard } from "./plan-offer-card.tsx";
import { useBilling } from "./use-billing.ts";

const PERIOD_LABELS: { readonly [Period in BillingPeriod]: string } = {
  [BillingPeriods.Month]: "Monthly",
  [BillingPeriods.Year]: "Yearly",
};

const dateOf = (date: Date) => date.toLocaleDateString(undefined, { dateStyle: "medium" });

const subscriptionSummaryOf = (currentSubscription: CurrentSubscription | null) => {
  if (currentSubscription === null) return "Every feature, within these limits.";
  const period = PERIOD_LABELS[currentSubscription.period];
  const endsOn = dateOf(currentSubscription.currentPeriodEnd);
  if (currentSubscription.cancelAtPeriodEnd) return `${period} · ends on ${endsOn}, then Free`;
  if (currentSubscription.status === "trialing") return `${period} · trial until ${endsOn}`;
  return `${period} · renews on ${endsOn}`;
};

const offerChoiceOf = (planOffer: PlanOffer, billingOverview: BillingOverview) => {
  const { subscription } = billingOverview;
  if (subscription === null) return "upgrade";
  if (subscription.plan === planOffer.plan && subscription.period === planOffer.period) {
    return "current";
  }
  return "switch";
};

const usageOf = (used: number, limit: number) => {
  if (used >= limit) return `${used} of ${limit} · limit reached`;
  return `${used} of ${limit}`;
};

function UsageMeter(props: { label: string; used: number; limit: number | null }) {
  const { label, used, limit } = props;
  if (limit === null) {
    return (
      <div className="flex gap-3 text-xs/relaxed">
        <span className="font-medium">{label}</span>
        <span className="ml-auto text-muted-foreground tabular-nums">{used} · unlimited</span>
      </div>
    );
  }
  return (
    <Progress value={Math.min(used, limit)} max={limit}>
      <ProgressLabel>{label}</ProgressLabel>
      <ProgressValue>{() => usageOf(used, limit)}</ProgressValue>
    </Progress>
  );
}

export function BillingSection() {
  const { checkout } = useSearch({ from: "/_signed-in" });
  const billing = useBilling(checkout === "succeeded");
  const [period, setPeriod] = useState<BillingPeriod>(BillingPeriods.Month);
  const [choosing, setChoosing] = useState<PlanChoice | null>(null);
  const startCheckout = useMutation({
    mutationFn: (planChoice: PlanChoice) =>
      runApi((client) => client.billing.startCheckout({ payload: planChoice })),
    onMutate: setChoosing,
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (error) => {
      setChoosing(null);
      toast.error(`Could not start the checkout: ${errorMessage(error)}`);
    },
  });
  const openBillingPortal = useMutation({
    mutationFn: () => runApi((client) => client.billing.openBillingPortal()),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (error) => toast.error(`Could not open the billing portal: ${errorMessage(error)}`),
  });

  if (billing.isPending) return <Spinner />;
  if (billing.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load billing</AlertTitle>
        <AlertDescription>{errorMessage(billing.error)}</AlertDescription>
      </Alert>
    );
  }
  const billingOverview = billing.data;
  const { plan, limits, usage, subscription, offers } = billingOverview;
  const periodOffers = offers.filter((planOffer) => planOffer.period === period);
  const awaitingSubscription = checkout === "succeeded" && subscription === null;

  return (
    <div className="flex flex-col gap-4">
      {awaitingSubscription && (
        <Alert>
          <Spinner />
          <AlertTitle>Confirming your payment</AlertTitle>
          <AlertDescription>
            Your new plan shows here once the payment is confirmed, usually within a few seconds.
          </AlertDescription>
        </Alert>
      )}
      <Card size="sm">
        <CardHeader>
          <CardTitle>{PLAN_NAMES[plan]} plan</CardTitle>
          <CardDescription>{subscriptionSummaryOf(subscription)}</CardDescription>
          {subscription !== null && (
            <CardAction>
              <Button
                variant="outline"
                size="sm"
                disabled={openBillingPortal.isPending}
                onClick={() => openBillingPortal.mutate()}
              >
                {openBillingPortal.isPending && <Spinner data-icon="inline-start" />}
                Manage billing
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-5">
            <UsageMeter
              label="Running sandboxes"
              used={usage.runningSandboxes}
              limit={limits.runningSandboxes}
            />
            <UsageMeter
              label="Repositories"
              used={usage.repositories}
              limit={limits.repositories}
            />
          </div>
        </CardContent>
      </Card>
      {offers.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Plans</h3>
            <Tabs
              value={period}
              onValueChange={(value) => {
                if (value === BillingPeriods.Month || value === BillingPeriods.Year) {
                  setPeriod(value);
                }
              }}
            >
              <TabsList>
                <TabsTrigger value={BillingPeriods.Month}>Monthly</TabsTrigger>
                <TabsTrigger value={BillingPeriods.Year}>Yearly</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {periodOffers.map((planOffer) => {
              const offerChoice = offerChoiceOf(planOffer, billingOverview);
              return (
                <PlanOfferCard
                  key={`${planOffer.plan}-${planOffer.period}`}
                  offer={planOffer}
                  choice={offerChoice}
                  pending={
                    choosing?.plan === planOffer.plan && choosing.period === planOffer.period
                  }
                  disabled={awaitingSubscription || choosing !== null}
                  onChoose={() => {
                    if (offerChoice === "switch") {
                      openBillingPortal.mutate();
                      return;
                    }
                    startCheckout.mutate({ plan: planOffer.plan, period: planOffer.period });
                  }}
                />
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
