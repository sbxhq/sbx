import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { ServiceAccount } from "./ServiceAccount.ts";

export const ServiceHandlers = HttpApiBuilder.group(
  Api,
  "service",
  Effect.fn(function* (handlers) {
    const serviceAccount = yield* ServiceAccount;
    return handlers.handleAll({
      services: () => serviceAccount.offeredServices,
      detectSettings: ({ params, payload }) =>
        serviceAccount.detectSettings(params.serviceId, payload.key),
      testKey: ({ params, payload }) =>
        serviceAccount.testKey(params.serviceId, payload.key, payload.settings),
      settingChoices: ({ params, payload }) =>
        serviceAccount.settingChoices(
          params.serviceId,
          payload.key,
          payload.setting,
          payload.settings,
        ),
      accounts: Effect.fn(function* () {
        const { organizationId } = yield* CurrentUser;
        return yield* serviceAccount.list(organizationId);
      }),
      addAccount: Effect.fn(function* ({ payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* serviceAccount.add(organizationId, payload);
      }),
      replaceAccountKey: Effect.fn(function* ({ params, payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* serviceAccount.replaceKey(
          organizationId,
          params.serviceAccountId,
          payload.key,
        );
      }),
      checkAccount: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* serviceAccount.check(organizationId, params.serviceAccountId);
      }),
      openSettingChoices: Effect.fn(function* ({ params, payload }) {
        const { organizationId } = yield* CurrentUser;
        return yield* serviceAccount.openSettingChoices(
          organizationId,
          params.serviceAccountId,
          payload.setting,
          payload.settings,
        );
      }),
      removeAccount: Effect.fn(function* ({ params }) {
        const { organizationId } = yield* CurrentUser;
        return yield* serviceAccount.remove(organizationId, params.serviceAccountId);
      }),
    });
  }),
).pipe(Layer.provide(ServiceAccount.layer));
