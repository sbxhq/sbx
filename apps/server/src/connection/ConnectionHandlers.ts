import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Connection } from "./Connection.ts";

export const ConnectionHandlers = HttpApiBuilder.group(
  Api,
  "connection",
  Effect.fn(function* (handlers) {
    const connection = yield* Connection;
    return handlers.handleAll({
      list: Effect.fn(function* () {
        const { organizationId } = yield* CurrentUser;
        return yield* connection.list(organizationId);
      }),
      providers: () => connection.offeredProviders,
      add: Effect.fn(function* ({ payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* connection.add(organizationId, payload);
      }),
      testKey: ({ payload }) => connection.testKey(payload),
      detectSettings: ({ params, payload }) =>
        connection.detectSettings(params.providerId, payload),
      settingChoices: ({ params, payload }) =>
        connection.settingChoices(params.providerId, payload),
      replaceKey: Effect.fn(function* ({ params, payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* connection.replaceKey(organizationId, params.connectionId, payload.key);
      }),
      checkKey: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* connection.checkKey(organizationId, params.connectionId);
      }),
      buildBaseImage: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* connection.buildBaseImage(organizationId, params.connectionId);
      }),
      baseImageLog: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* connection.baseImageLog(organizationId, params.connectionId);
      }),
      setDefaultConnection: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* connection.setDefault(organizationId, params.connectionId);
      }),
      remove: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* connection.remove(organizationId, params.connectionId);
      }),
    });
  }),
).pipe(Layer.provide(Connection.layer));
