import type { OrganizationId } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AuthStore } from "../../auth/AuthStore.ts";
import { SandboxStore } from "../../sandbox/SandboxStore.ts";
import { Webhook } from "../../webhook/api/Webhook.ts";
import { OrganizationDeletionStore } from "../OrganizationDeletionStore.ts";

/**
 * Asking for an organization to go, a person's own or a team its last member deletes: what has to
 * start in the request, before its last member leaves it. The OrganizationDeletion job empties it
 * once nobody is in it.
 */
export class OrganizationDeletionRequest extends Context.Service<OrganizationDeletionRequest>()(
  "@sbx/server/account/api/OrganizationDeletionRequest",
  {
    make: Effect.gen(function* () {
      const authStore = yield* AuthStore;
      const sandboxStore = yield* SandboxStore;
      const webhook = yield* Webhook;
      const organizationDeletionStore = yield* OrganizationDeletionStore;

      /** Safe to ask again, so a request that failed halfway is finished by the next. */
      const request = Effect.fn("OrganizationDeletionRequest.request")(function* (
        organizationId: OrganizationId,
      ) {
        yield* organizationDeletionStore.request(organizationId);
        yield* authStore.deleteInvitationsOf(organizationId);
        yield* sandboxStore.deleteSandboxesOf(organizationId);
        // Webhooks are removed at the provider by their own workflow, started only here.
        const organizationWebhooks = yield* webhook.list(organizationId);
        yield* Effect.forEach(
          organizationWebhooks,
          ({ id }) =>
            webhook.remove(organizationId, id).pipe(
              Effect.catchTag("WebhookBusy", () =>
                Effect.logInfo("A webhook is busy; its removal is asked again later", { id }),
              ),
              Effect.orDie,
            ),
          { discard: true },
        );
      });

      return { request };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(AuthStore.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(Webhook.layer),
    Layer.provide(OrganizationDeletionStore.layer),
  );
}
