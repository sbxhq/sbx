import * as Crypto from "node:crypto";

import { BillingEventNotVerified, OrganizationId } from "@sbx/contract";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { sameSignature } from "../../connection/provider/signatures.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { BillingSync, BillingSyncJob, billingQueueOf } from "../messages.ts";
import { Polar } from "../Polar.ts";

/** Polar signs each attempt's timestamp; an attempt older than this is refused. */
const SIGNATURE_TOLERANCE = Duration.minutes(5);

const STANDARD_SECRET_PREFIX = "whsec_";

/**
 * Polar signs with a `whsec_` secret's base64-decoded bytes when it was issued after September 8,
 * 2026, and with the secret's text before that (and for `polar webhook listen`), so both are tried,
 * as Polar's SDKs do.
 */
const signingKeysOf = (webhookSecret: Redacted.Redacted) => {
  const secret = Redacted.value(webhookSecret);
  const textKey = Buffer.from(secret, "utf8");
  if (!secret.startsWith(STANDARD_SECRET_PREFIX)) return [textKey];
  return [Buffer.from(secret.slice(STANDARD_SECRET_PREFIX.length), "base64"), textKey];
};

/** Standard Webhooks: base64 HMAC-SHA256 over `<id>.<timestamp>.<raw body>`. */
const polarSignaturesOf = (
  webhookSecret: Redacted.Redacted,
  webhookId: string,
  timestamp: string,
  body: string,
) =>
  signingKeysOf(webhookSecret).map((signingKey) =>
    Crypto.createHmac("sha256", signingKey)
      .update(`${webhookId}.${timestamp}.${body}`)
      .digest("base64"),
  );

const EventType = Schema.Struct({ type: Schema.String });

/** The events that can change an organization's subscription; the endpoint is sent others too. */
const SubscriptionEventType = Schema.Literals([
  "subscription.created",
  "subscription.updated",
  "subscription.active",
  "subscription.canceled",
  "subscription.uncanceled",
  "subscription.revoked",
  "subscription.past_due",
]);

const SubscriptionEvent = Schema.Struct({
  data: Schema.Struct({
    customer: Schema.Struct({ external_id: Schema.NullOr(Schema.String) }),
  }),
});

const CustomerStateEvent = Schema.Struct({
  data: Schema.Struct({ external_id: Schema.NullOr(Schema.String) }),
});

/** A delivery Polar signed that sbx can't read is a defect: 500, which Polar's log shows. */
const decodeEvent = <S extends Schema.Constraint>(schema: S, body: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(body).pipe(Effect.orDie);

/** Which customer an event is about: its external id, which sbx sets to the organization's id. */
const externalIdOf = Effect.fnUntraced(function* (body: string) {
  const { type } = yield* decodeEvent(EventType, body);
  if (Schema.is(SubscriptionEventType)(type)) {
    return (yield* decodeEvent(SubscriptionEvent, body)).data.customer.external_id;
  }
  if (type === "customer.state_changed") {
    return (yield* decodeEvent(CustomerStateEvent, body)).data.external_id;
  }
  return null;
});

/** Read the subscription from Polar after acknowledging its signed delivery. */
export class BillingEvents extends Context.Service<BillingEvents>()(
  "@sbx/server/billing/api/BillingEvents",
  {
    make: Effect.gen(function* () {
      const polar = yield* Polar;
      const outbox = yield* Outbox;

      const receiveEvent = Effect.fn("BillingEvents.receiveEvent")(function* (delivery: {
        readonly headers: Headers.Headers;
        readonly body: string;
      }) {
        const header = (name: string) =>
          Option.getOrElse(Headers.get(delivery.headers, name), () => "");
        const webhookId = header("webhook-id");
        const timestamp = header("webhook-timestamp");
        const refuse = (message: string) =>
          Effect.logWarning("Refused a billing delivery", { webhookId, message }).pipe(
            Effect.andThen(Effect.fail(new BillingEventNotVerified({ message }))),
          );
        const signedAt = Number(timestamp) * 1000;
        if (
          timestamp === "" ||
          !Number.isFinite(signedAt) ||
          Math.abs((yield* Clock.currentTimeMillis) - signedAt) >
            Duration.toMillis(SIGNATURE_TOLERANCE)
        ) {
          return yield* refuse("The delivery's webhook-timestamp is missing or too old.");
        }
        const expected = polarSignaturesOf(
          polar.webhookSecret,
          webhookId,
          timestamp,
          delivery.body,
        );
        // `v1,<signature>` once per secret it is signed with, separated by spaces.
        const signatures = header("webhook-signature")
          .split(" ")
          .filter((versioned) => versioned.startsWith("v1,"))
          .map((versioned) => versioned.slice("v1,".length));
        if (
          webhookId === "" ||
          !signatures.some((signature) =>
            expected.some((expectedSignature) => sameSignature(signature, expectedSignature)),
          )
        ) {
          return yield* refuse("The webhook-signature doesn't match the webhook's secret.");
        }
        const externalId = yield* externalIdOf(delivery.body);
        if (externalId === null) return;
        const organizationId = Schema.decodeOption(OrganizationId)(externalId);
        // A customer sbx didn't make, such as one from Polar's dashboard.
        if (Option.isNone(organizationId)) return;
        // Stored before Polar is answered: a 500 makes Polar deliver it again.
        yield* outbox.enqueue(BillingSyncJob, {
          queue: billingQueueOf(organizationId.value),
          deduplicationKey: webhookId,
          // None: the organization may be a team its checkout hasn't created yet, which a dead
          // letter can't point at. The hourly reconcile sends the sync again instead.
          organizationId: null,
          payload: BillingSync.make({ organizationId: organizationId.value }),
        });
        yield* Effect.logInfo("Stored a billing event", {
          webhookId,
          organizationId: organizationId.value,
        });
      });

      return { receiveEvent };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Polar.layer),
    Layer.provide(Outbox.layer),
  );
}
