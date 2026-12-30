import { PLAN_NAMES, type PlanOffer, Plans } from "@sbx/contract";
import { Avatar, AvatarFallback } from "@sbx/ui/components/avatar";
import { Skeleton } from "@sbx/ui/components/skeleton";
import { Text } from "@sbx/ui/components/text";
import { CheckIcon } from "lucide-react";

import { money, perOf } from "../billing/offer-price.ts";
import { planAdditionsOf } from "../billing/plan-additions-of.ts";
import { useBilling } from "../billing/use-billing.ts";

/**
 * What is being bought. It gives the plan's price and no total: seats, tax and discounts are picked
 * in the payment provider's form, which adds them up itself.
 */
export function NewTeamOrder(props: { name: string }) {
  const billing = useBilling();
  const newTeamOffer = billing.data?.newTeamOffer ?? null;
  let name = props.name.trim();
  if (name === "") name = "Your team";
  return (
    <section aria-label="Your order" className="grid max-w-lg gap-10 px-12 py-16">
      <div className="flex items-center gap-4">
        <Avatar size="lg">
          <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
        </Avatar>
        <div className="grid min-w-0">
          <Text variant="title" className="truncate">
            {name}
          </Text>
          <Text>{PLAN_NAMES[Plans.Team]} plan</Text>
        </div>
      </div>
      <div className="grid gap-1">
        {billing.isPending && <Skeleton className="h-14 w-48" />}
        {newTeamOffer !== null && <OfferPrice newTeamOffer={newTeamOffer} />}
      </div>
      <ul className="grid gap-3">
        {planAdditionsOf(Plans.Team).map((addition) => (
          <li key={addition} className="flex items-center gap-3">
            <CheckIcon aria-hidden="true" className="size-4 text-muted-foreground" />
            <Text variant="aside">{addition}</Text>
          </li>
        ))}
      </ul>
    </section>
  );
}

function OfferPrice(props: { newTeamOffer: PlanOffer }) {
  const { amount, currency, seats } = props.newTeamOffer;
  return (
    <>
      <Text variant="page-title" render={<p />}>
        {money(amount, currency)} {perOf(props.newTeamOffer)}
      </Text>
      {seats !== null && (
        <Text>
          {seats.included} seats included, then {money(seats.amount, currency)} a person
        </Text>
      )}
    </>
  );
}
