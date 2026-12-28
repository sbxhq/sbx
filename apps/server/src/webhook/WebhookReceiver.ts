import {
  type ConnectionId,
  type OrganizationId,
  type WebhookId,
  WebhookStatuses,
} from "@sbx/contract";
import { and, count, eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";

import { Database } from "../database/Database.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { webhooks } from "./schema.ts";
import { signingSecretOf } from "./signingSecretOf.ts";
import { makeSettledCache } from "../cache/settledCache.ts";

const SIGNING_SECRET_CACHE_TTL = Duration.minutes(10);
const SIGNING_SECRET_CACHE_CAPACITY = 1000;

/**
 * Where a webhook receives (its URL), the secret a delivery is checked with (cached), and whether a
 * connection has one. At the feature's root: its API, its operation and other features use it.
 */
export class WebhookReceiver extends Context.Service<WebhookReceiver>()(
  "@sbx/server/webhook/WebhookReceiver",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const secretStore = yield* SecretStore;
      const { apiUrl } = yield* ServerConfig;

      // Read for every event; a step that changes or removes a secret drops it.
      const signingSecrets = yield* makeSettledCache(
        Effect.fnUntraced(function* (webhookId: WebhookId) {
          const [storedWebhook] = yield* database
            .select({ organizationId: webhooks.organizationId })
            .from(webhooks)
            .where(eq(webhooks.id, webhookId));
          if (storedWebhook === undefined) return Option.none<Redacted.Redacted>();
          return yield* secretStore.get(
            ...signingSecretOf(storedWebhook.organizationId, webhookId),
          );
        }, Effect.orDie),
        {
          capacity: SIGNING_SECRET_CACHE_CAPACITY,
          timeToLive: (exit) => {
            if (Exit.isSuccess(exit) && Option.isSome(exit.value)) return SIGNING_SECRET_CACHE_TTL;
            return Duration.zero;
          },
        },
      );
      const forgetSigningSecret = (webhookId: WebhookId) => signingSecrets.invalidate(webhookId);

      /**
       * Names the connection (at most one webhook each), so it is known before the webhook is
       * added and sbx finds what it registered at the provider by it.
       */
      const urlOf = (connectionId: ConnectionId) =>
        new URL(`/api/webhooks/connections/${connectionId}/events`, apiUrl).href;

      const cachedSigningSecret = (webhookId: WebhookId) => signingSecrets.get(webhookId);

      /** A registered webhook: an operation then waits for an event instead of polling. */
      const receivesEvents = Effect.fn("WebhookReceiver.receivesEvents")(function* (
        connectionId: ConnectionId,
      ) {
        const [registeredWebhook] = yield* database
          .select({ id: webhooks.id })
          .from(webhooks)
          .where(
            and(
              eq(webhooks.connectionId, connectionId),
              eq(webhooks.status, WebhookStatuses.Registered),
            ),
          )
          .pipe(Effect.orDie);
        return registeredWebhook !== undefined;
      });

      /** In any state, unlike `receivesEvents`. */
      const connectionHasWebhook = Effect.fn("WebhookReceiver.connectionHasWebhook")(function* (
        connectionId: ConnectionId,
      ) {
        const [connectionWebhook] = yield* database
          .select({ id: webhooks.id })
          .from(webhooks)
          .where(eq(webhooks.connectionId, connectionId))
          .limit(1)
          .pipe(Effect.orDie);
        return connectionWebhook !== undefined;
      });

      /** How many of the organization's webhooks are left, removing or not. */
      const countWebhooksOf = Effect.fn("WebhookReceiver.countWebhooksOf")(function* (
        organizationId: OrganizationId,
      ) {
        const [counted] = yield* database
          .select({ webhooks: count() })
          .from(webhooks)
          .where(eq(webhooks.organizationId, organizationId))
          .pipe(Effect.orDie);
        return counted?.webhooks ?? 0;
      });

      return {
        urlOf,
        countWebhooksOf,
        cachedSigningSecret,
        forgetSigningSecret,
        receivesEvents,
        connectionHasWebhook,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Database.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(ServerConfig.layer),
  );
}
