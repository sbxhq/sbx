import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Billing } from "./Billing.ts";
import { BillingEvents } from "./BillingEvents.ts";

export const BillingHandlers = HttpApiBuilder.group(
  Api,
  "billing",
  Effect.fn(function* (handlers) {
    const billing = yield* Billing;
    const billingEvents = yield* BillingEvents;
    return handlers.handleAll({
      getBilling: Effect.fn(function* () {
        return yield* billing.overview((yield* CurrentUser).organizationId);
      }),
      startCheckout: Effect.fn(function* ({ payload }) {
        return yield* billing.startCheckout((yield* CurrentUser).organizationId, payload);
      }),
      startTeamCheckout: Effect.fn(function* ({ payload }) {
        return yield* billing.startTeamCheckout((yield* CurrentUser).userId, payload);
      }),
      changeSeats: Effect.fn(function* ({ payload }) {
        return yield* billing.changeSeats((yield* CurrentUser).organizationId, payload);
      }),
      openBillingPortal: Effect.fn(function* () {
        return yield* billing.openPortal((yield* CurrentUser).organizationId);
      }),
      receiveBillingEvent: Effect.fn(function* ({ request }) {
        const body = yield* request.text.pipe(Effect.orDie);
        return yield* billingEvents.receiveEvent({ headers: request.headers, body });
      }),
    });
  }),
).pipe(Layer.provide(Billing.layer), Layer.provide(BillingEvents.layer));
