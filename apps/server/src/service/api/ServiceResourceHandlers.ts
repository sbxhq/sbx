import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { ServiceResource } from "./ServiceResource.ts";

export const ServiceResourceHandlers = HttpApiBuilder.group(
  Api,
  "serviceResource",
  Effect.fn(function* (handlers) {
    const serviceResource = yield* ServiceResource;
    return handlers.handleAll({
      list: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* serviceResource.list(organizationId, params.sandboxId);
      }),
      remove: Effect.fn(function* ({ params }) {
        const { userId, organizationId, role } = yield* CurrentUser;
        return yield* serviceResource.remove(
          organizationId,
          params.sandboxId,
          params.serviceResourceId,
          { userId, role },
        );
      }),
      reset: Effect.fn(function* ({ params }) {
        const { userId, organizationId, role } = yield* CurrentUser;
        return yield* serviceResource.reset(
          organizationId,
          params.sandboxId,
          params.serviceResourceId,
          { userId, role },
        );
      }),
    });
  }),
).pipe(Layer.provide(ServiceResource.layer));
