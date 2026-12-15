import { BillingPeriods, PLAN_LIMITS, PLAN_NAMES, type PlanOffer } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@sbx/ui/components/card";
import { Spinner } from "@sbx/ui/components/spinner";
import { CheckIcon } from "lucide-react";

const fractionDigitsOf = (amount: number) => {
  if (amount % 100 === 0) return 0;
  return 2;
};

const priceOf = (amount: number, currency: string) => {
  const fractionDigits = fractionDigitsOf(amount);
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(amount / 100);
};

const PERIOD_NAMES = { [BillingPeriods.Month]: "month", [BillingPeriods.Year]: "year" } as const;

const countOf = (limit: number | null, one: string, many: string) => {
  if (limit === null) return `Unlimited ${many}`;
  if (limit === 1) return `1 ${one}`;
  return `${limit} ${many}`;
};

/** Upgrading starts a checkout; a plan that pays already switches in the billing portal. */
type OfferChoice = "current" | "upgrade" | "switch";

const CHOICE_LABELS: { readonly [Choice in OfferChoice]: string } = {
  current: "Current plan",
  upgrade: "Upgrade",
  switch: "Switch in billing portal",
};

const buttonVariantOf = (offerChoice: OfferChoice) => {
  if (offerChoice === "upgrade") return "default";
  return "outline";
};

export function PlanOfferCard(props: {
  offer: PlanOffer;
  choice: OfferChoice;
  pending: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const { offer, choice, pending, disabled, onChoose } = props;
  const limits = PLAN_LIMITS[offer.plan];
  const features = [
    countOf(limits.runningSandboxes, "running sandbox", "running sandboxes"),
    countOf(limits.repositories, "repository", "repositories"),
    "Every feature, unlimited members",
  ];
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{PLAN_NAMES[offer.plan]}</CardTitle>
        <CardDescription>
          {priceOf(offer.amount, offer.currency)} / {PERIOD_NAMES[offer.period]}
          {offer.period === BillingPeriods.Year &&
            ` · ${priceOf(Math.round(offer.amount / 12), offer.currency)} / month`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col gap-1.5">
          {features.map((feature) => (
            <li key={feature} className="flex items-start gap-2">
              <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              {feature}
            </li>
          ))}
        </ul>
      </CardContent>
      <CardFooter>
        <Button
          className="w-full"
          variant={buttonVariantOf(choice)}
          disabled={choice === "current" || pending || disabled}
          onClick={onChoose}
        >
          {pending && <Spinner data-icon="inline-start" />}
          {CHOICE_LABELS[choice]}
        </Button>
      </CardFooter>
    </Card>
  );
}
