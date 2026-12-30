import { BillingPeriods, type PlanOffer } from "@sbx/contract";

export const money = (amount: number, currency: string) => {
  let digits = 2;
  if (amount % 100 === 0) digits = 0;
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount / 100);
};

export const perOf = (planOffer: PlanOffer) => {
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

/** "$12.99 a month for 3, then $5 a person". */
export const priceOf = (planOffer: PlanOffer) =>
  `${money(planOffer.amount, planOffer.currency)} ${perOf(planOffer)}${seatPriceOf(planOffer)}`;
