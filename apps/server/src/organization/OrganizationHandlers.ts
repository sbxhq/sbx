import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Organization } from "./Organization.ts";

export const OrganizationHandlers = HttpApiBuilder.group(
  Api,
  "organization",
  Effect.fn(function* (handlers) {
    const organization = yield* Organization;
    return handlers.handleAll({
      changeSlug: Effect.fn(function* ({ params, payload }) {
        return yield* organization.changeSlug(yield* CurrentUser, params.organizationId, payload);
      }),
      transferOwnership: Effect.fn(function* ({ params, payload }) {
        yield* organization.transferOwnership(yield* CurrentUser, params.organizationId, payload);
      }),
      removeMember: Effect.fn(function* ({ params }) {
        yield* organization.removeMember(yield* CurrentUser, params.organizationId, params.userId);
      }),
      leaveTeam: Effect.fn(function* ({ params }) {
        yield* organization.leaveTeam(yield* CurrentUser, params.organizationId);
      }),
      deleteTeam: Effect.fn(function* ({ params }) {
        yield* organization.deleteTeam(yield* CurrentUser, params.organizationId);
      }),
    });
  }),
).pipe(Layer.provide(Organization.layer));
