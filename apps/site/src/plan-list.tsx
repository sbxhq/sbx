import { PLAN_LIMITS, PLAN_NAMES, Plans, type Plan } from "@sbx/contract/billing/fields";
import { buttonVariants } from "@sbx/ui/components/button";
import { cn } from "cn";

import { signUpUrl } from "./links.ts";
import { Reveal } from "./reveal.tsx";
import { SectionLabel } from "./section-label.tsx";

const counted = (amount: number, singular: string, plural: string) => {
  if (amount === 1) return `1 ${singular}`;
  return `${amount} ${plural}`;
};

const limitsOf = (plan: Plan) => {
  const { runningSandboxes, repositories } = PLAN_LIMITS[plan];
  const sandboxes = counted(runningSandboxes, "running sandbox", "running sandboxes");
  if (repositories === null) return [sandboxes, "Unlimited repositories"];
  return [sandboxes, counted(repositories, "repository", "repositories")];
};

// Prices are Polar's products; the page can't read them, so they are written here.
const offers: ReadonlyArray<{
  plan: Plan;
  price: string;
  period: string;
  cta: string;
  features: ReadonlyArray<string>;
  featured: boolean;
}> = [
  {
    plan: Plans.Free,
    price: "$0",
    period: "",
    cta: "Start for free",
    features: ["Previews, SSH and logs"],
    featured: false,
  },
  {
    plan: Plans.Pro,
    price: "$7.99",
    period: "/ month",
    cta: "Start a 14-day trial",
    features: ["Coding agents", "Pull request sandboxes", "Private previews"],
    featured: true,
  },
  {
    plan: Plans.Team,
    price: "$12.99",
    period: "/ month",
    cta: "Start a 14-day trial",
    features: ["3 seats, then $5 each", `Everything in ${PLAN_NAMES[Plans.Pro]}`],
    featured: false,
  },
];

// The other plans get a see-through button with a thin border, like Sign in in the header, which
// stays the same in dark mode, where the outline variant fills in grey.
const buttonFor = (featured: boolean) => {
  if (featured) return buttonVariants();
  return cn(buttonVariants({ variant: "ghost" }), "border-border");
};

export function PlanList() {
  return (
    <section id="pricing" className="mx-auto max-w-6xl px-6 py-24">
      <Reveal>
        <div className="mb-12 max-w-170">
          <SectionLabel>Pricing</SectionLabel>
          <h2 className="heading-3">Pay for sandboxes, not for servers</h2>
        </div>
        <div className="grid overflow-hidden rounded-2xl border border-border md:grid-cols-3">
          {offers.map((offer) => (
            <article
              key={offer.plan}
              className={cn(
                "flex flex-col border-t border-border p-8 first:border-t-0 md:border-t-0 md:border-l md:first:border-l-0",
                offer.featured && "bg-card",
              )}
            >
              <h3 className="flex items-center gap-2 title-2">
                {offer.featured && <span aria-hidden="true" className="size-1.5 bg-primary" />}
                {PLAN_NAMES[offer.plan]}
              </h3>
              <p className="mt-6 flex items-baseline gap-1.5">
                <span className="heading-3">{offer.price}</span>
                <span className="text-sm text-muted-foreground">{offer.period}</span>
              </p>
              <a href={signUpUrl} className={cn(buttonFor(offer.featured), "button-md mt-6")}>
                {offer.cta}
              </a>
              <ul className="mt-8 space-y-3 text-sm">
                {[...limitsOf(offer.plan), ...offer.features].map((planPoint) => (
                  <li key={planPoint} className="flex items-center gap-2.5">
                    <span aria-hidden="true" className="size-1.5 shrink-0 bg-primary" />
                    {planPoint}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </Reveal>
    </section>
  );
}
