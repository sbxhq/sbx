import { Authentication, CurrentUser, OrganizationId, Unauthorized, UserId } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpServerRequest } from "effect/http";

import { Auth } from "./Auth.ts";
import { BetterAuthCallFailed } from "./errors.ts";

const isUserId = Schema.is(UserId);
const isOrganizationId = Schema.is(OrganizationId);

export const AuthenticationLayer = Layer.effect(
  Authentication,
  Effect.gen(function* () {
    const auth = yield* Auth;

    const organizationOf = Effect.fnUntraced(function* (
      userId: UserId,
      active: string | null | undefined,
    ) {
      if (isOrganizationId(active)) return active;
      const requestAuth = yield* auth.forRequest;
      const fallback = yield* Effect.tryPromise({
        try: () => requestAuth.activeOrganizationFor(userId),
        catch: (cause) => new BetterAuthCallFailed({ cause }),
      }).pipe(Effect.orDie);
      if (isOrganizationId(fallback)) return fallback;
      return yield* new Unauthorized({ message: "Sign in first." });
    });

    return Authentication.of(
      Effect.fn("Authentication")(function* (httpEffect) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const requestAuth = yield* auth.forRequest;
        const authSession = yield* Effect.tryPromise({
          try: () => requestAuth.session(new Headers(request.headers)),
          catch: (cause) => new BetterAuthCallFailed({ cause }),
        }).pipe(Effect.orDie);
        if (authSession === null) return yield* new Unauthorized({ message: "Sign in first." });
        const userId = authSession.user.id;
        if (!isUserId(userId)) return yield* new Unauthorized({ message: "Sign in first." });
        const organizationId = yield* organizationOf(
          userId,
          authSession.session.activeOrganizationId,
        );
        return yield* Effect.provideService(httpEffect, CurrentUser, {
          userId,
          name: authSession.user.name,
          email: authSession.user.email,
          organizationId,
        });
      }),
    );
  }),
).pipe(Layer.provide(Auth.layer));
