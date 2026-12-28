import {
  allows,
  Authentication,
  CurrentUser,
  ORGANIZATION_HEADER,
  OrganizationId,
  OrganizationNotFound,
  RequiredAction,
  RoleNotAllowed,
  Unauthorized,
  UserId,
  roleRefusalOf,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpServerRequest } from "effect/http";

import { Auth } from "./Auth.ts";

const isUserId = Schema.is(UserId);
const isOrganizationId = Schema.is(OrganizationId);

export const AuthenticationLayer = Layer.effect(
  Authentication,
  Effect.gen(function* () {
    const auth = yield* Auth;

    /**
     * The session's organization and the person's role in it. A session without one, or with one
     * the person has left or that was deleted, falls back to the last they used or their personal one.
     */
    const membershipOf = Effect.fnUntraced(function* (
      userId: UserId,
      active: string | null | undefined,
    ) {
      if (isOrganizationId(active)) {
        const activeRole = yield* auth.roleIn(userId, active);
        if (activeRole !== null) return { organizationId: active, role: activeRole };
      }
      const fallback = yield* auth.activeOrganizationFor(userId);
      if (!isOrganizationId(fallback))
        return yield* new Unauthorized({ message: "Sign in first." });
      const fallbackRole = yield* auth.roleIn(userId, fallback);
      if (fallbackRole === null) return yield* new Unauthorized({ message: "Sign in first." });
      return { organizationId: fallback, role: fallbackRole };
    });

    /**
     * The organization the request names and the person's role in it; null when it names none. One
     * they aren't a member of is not found, never the session's instead, so a page never shows
     * another organization's data under its own address.
     */
    const membershipIn = Effect.fnUntraced(function* (userId: UserId, named: string | undefined) {
      if (named === undefined) return null;
      const notFound = new OrganizationNotFound({ message: "You're not a member of this team." });
      if (!isOrganizationId(named)) return yield* notFound;
      const namedRole = yield* auth.roleIn(userId, named);
      if (namedRole === null) return yield* notFound;
      return { organizationId: named, role: namedRole };
    });

    return Authentication.of(
      Effect.fn("Authentication")(function* (httpEffect, { endpoint }) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const authSession = yield* auth.session(new Headers(request.headers));
        if (authSession === null) return yield* new Unauthorized({ message: "Sign in first." });
        const userId = authSession.user.id;
        if (!isUserId(userId)) return yield* new Unauthorized({ message: "Sign in first." });
        const { organizationId, role } =
          (yield* membershipIn(userId, request.headers[ORGANIZATION_HEADER])) ??
          (yield* membershipOf(userId, authSession.session.activeOrganizationId));
        const requiredAction = Context.getOption(endpoint.annotations, RequiredAction);
        if (Option.isSome(requiredAction) && !allows(role, requiredAction.value)) {
          return yield* new RoleNotAllowed({
            message: roleRefusalOf(requiredAction.value),
            action: requiredAction.value,
          });
        }
        return yield* Effect.provideService(httpEffect, CurrentUser, {
          userId,
          name: authSession.user.name,
          email: authSession.user.email,
          organizationId,
          role,
        });
      }),
    );
  }),
).pipe(Layer.provide(Auth.layer));
