import { Api } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { Auth } from "../auth/Auth.ts";
import { BetterAuthCallFailed } from "../auth/errors.ts";

export const OrganizationHandlers = HttpApiBuilder.group(
  Api,
  "organization",
  Effect.fn(function* (handlers) {
    const auth = yield* Auth;
    return handlers.handleAll({
      createTeam: Effect.fn(function* ({ payload }) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const requestAuth = yield* auth.forRequest;
        const team = yield* Effect.tryPromise({
          try: () => requestAuth.createTeam(new Headers(request.headers), payload.name.trim()),
          catch: (cause) => new BetterAuthCallFailed({ cause }),
        }).pipe(Effect.orDie);
        return { ...team, personal: false };
      }),
    });
  }),
).pipe(Layer.provide(Auth.layer));
