import { type OrganizationId, PreviewAccesses, SandboxId, UserId } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Auth } from "../auth/Auth.ts";
import { Actor } from "../sandbox/SandboxStore.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { previewLabelOf, previewTargetOf } from "./previewAddress.ts";
import {
  forbiddenPage,
  notFoundPage,
  SIGN_IN_PATH,
  signInExpiredPage,
  signInRequiredPage,
} from "./previewPages.ts";
import { makeEdgeCached } from "../cache/EdgeCache.ts";
import { makeSettledCache } from "../cache/settledCache.ts";
import { PreviewRouteCache } from "./PreviewRouteCache.ts";

/**
 * The cookie that signs a person in to one preview host; sbx keeps it from the app. Over HTTPS it
 * is a `__Host-` cookie, which a browser refuses with a `Domain`: previews share one domain, so a
 * preview's script could otherwise set one for all of them and shadow another preview's. A browser
 * takes that prefix only on a `Secure` cookie, so plain HTTP (local development) keeps the plain name.
 */
export const previewCookieOf = (previewUrl: URL) => {
  if (previewUrl.protocol === "https:") return "__Host-sbx_preview";
  return "sbx_preview";
};

/** The header a script or an agent signs in with: a personal API key, as for the API. */
export const API_KEY_HEADER = "x-api-key";

export const SIGN_IN_START_PATH = "/api/previews/sign-in";

const COOKIE_TIME_TO_LIVE = Duration.hours(24);

/** How long a membership or an API key's person is trusted before it is read again. */
const ACCESS_TIME_TO_LIVE = Duration.minutes(1);

const CACHE_CAPACITY = 10_000;

const isUserId = Schema.is(UserId);

/** What a preview's cookie says, sealed by `Auth`: one person, on one sandbox's previews. */
const PreviewCookie = Schema.Struct({ userId: UserId, sandboxId: SandboxId });
const decodePreviewCookie = Schema.decodeUnknownOption(PreviewCookie);

/** Keeps the cookie's key apart from anything else `Auth.seal` makes. */
const PREVIEW_COOKIE_PURPOSE = "sbx-preview-cookie";

/** A one-time token on its way to a preview host, sealed with the sandbox it was made for. */
const SignInToken = Schema.Struct({ token: Schema.String, sandboxId: SandboxId });
const decodeSignInToken = Schema.decodeUnknownOption(SignInToken);

const PREVIEW_SIGN_IN_PURPOSE = "sbx-preview-sign-in";

/** As long as the one-time token inside it lives. */
const SIGN_IN_TOKEN_TIME_TO_LIVE = Duration.minutes(1);

class Membership extends Data.Class<{
  readonly userId: UserId;
  readonly organizationId: OrganizationId;
}> {}

/** What the access check decides for a request to a preview host. */
export type Admission = Data.TaggedEnum<{
  /** On to the preview, which wakes a paused sandbox as `actor`. */
  Admitted: { readonly actor: Actor };
  /** Answered here: sign in first, a 401 or 403, or a redeemed token's cookie. */
  Answered: { readonly response: HttpServerResponse.HttpServerResponse };
}>;
export const Admission = Data.taggedEnum<Admission>();

/** A path on the preview's own host: anything that would leave it is the root instead. */
const pathOnHost = (path: string | null, origin: string) => {
  const target = new URL(path ?? "/", origin);
  if (target.origin !== origin) return "/";
  // A dot segment can still leave `//other.host` as the path, which a browser reads as an origin.
  if (target.pathname.startsWith("//")) return "/";
  return `${target.pathname}${target.search}${target.hash}`;
};

/** A browser opening a page, which can be sent to sign in; any other request gets a 401. */
const isNavigation = (httpServerRequest: HttpServerRequest.HttpServerRequest) => {
  if (httpServerRequest.method !== "GET") return false;
  const fetchMode = httpServerRequest.headers["sec-fetch-mode"];
  if (fetchMode !== undefined) return fetchMode === "navigate";
  return (httpServerRequest.headers.accept ?? "").includes("text/html");
};

/**
 * Who may open a preview (`admit`, before the preview sees the request), and the sign-in to a
 * repository's private previews. A preview host can't see sbx's session,
 * which stays on the web app's origin, so a browser goes there once per preview host for a
 * one-time token of Better Auth's, redeemed on the preview's host for a cookie of its own. A
 * script or an agent sends its API key instead.
 */
export class PreviewSignIn extends Context.Service<PreviewSignIn>()(
  "@sbx/server/preview/PreviewSignIn",
  {
    make: Effect.gen(function* () {
      const auth = yield* Auth;
      const routes = yield* PreviewRouteCache;
      const { authUrl, previewUrl } = yield* ServerConfig;
      const previewCookieName = previewCookieOf(previewUrl);

      // Kept in the data center: a member removed, or one added, is seen within the minute.
      const memberships = makeEdgeCached({
        origin: previewUrl.origin,
        namespace: "preview-membership",
        keyOf: ({ userId, organizationId }: Membership) => `${userId}/${organizationId}`,
        schema: Schema.Boolean,
        lookup: (membership: Membership) =>
          auth.isMember(membership.userId, membership.organizationId),
        secondsOf: () => Duration.toSeconds(ACCESS_TIME_TO_LIVE),
      });

      const apiKeyPeople = yield* makeSettledCache(
        Effect.fnUntraced(function* (apiKey: string) {
          // A key Better Auth refuses signs in no one.
          return yield* auth.personOf(new Headers({ [API_KEY_HEADER]: apiKey }));
        }),
        { capacity: CACHE_CAPACITY, timeToLive: () => ACCESS_TIME_TO_LIVE },
      );

      /** The preview a request's host names, with who may open it; none when there's no sandbox. */
      const previewOfHost = Effect.fnUntraced(function* (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
      ) {
        const label = previewLabelOf(previewUrl, httpServerRequest.headers.host ?? "");
        const previewTarget = Option.flatMap(label, previewTargetOf);
        if (Option.isNone(label) || Option.isNone(previewTarget)) return Option.none();
        const { sandboxId } = previewTarget.value;
        const previewRoute = yield* routes.get(sandboxId);
        if (Option.isNone(previewRoute)) return Option.none();
        const { organizationId, previewAccess } = previewRoute.value;
        return Option.some({
          organizationId,
          previewAccess,
          label: label.value,
          sandboxId,
          previewOrigin: `${previewUrl.protocol}//${label.value}.${previewUrl.host}`,
        });
      });

      /** The person a preview request comes from, by the preview's cookie or an API key. */
      const personOf = Effect.fnUntraced(function* (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
        sandboxId: SandboxId,
      ) {
        const cookieValue = httpServerRequest.cookies[previewCookieName];
        if (cookieValue !== undefined) {
          const claims = yield* auth.unseal(cookieValue, PREVIEW_COOKIE_PURPOSE);
          const previewCookie = decodePreviewCookie(claims);
          // A cookie of another sandbox's host opens nothing here.
          if (Option.isSome(previewCookie) && previewCookie.value.sandboxId === sandboxId) {
            return Option.some(previewCookie.value.userId);
          }
        }
        const apiKey = httpServerRequest.headers[API_KEY_HEADER];
        if (apiKey === undefined) return Option.none<UserId>();
        return yield* apiKeyPeople.get(apiKey);
      });

      const signInFirst = (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
        label: string,
      ) => {
        if (!isNavigation(httpServerRequest)) return signInRequiredPage();
        const signInUrl = new URL(SIGN_IN_START_PATH, authUrl);
        signInUrl.search = new URLSearchParams({
          host: label,
          path: httpServerRequest.url,
        }).toString();
        return HttpServerResponse.redirect(signInUrl, { headers: { "cache-control": "no-store" } });
      };

      /**
       * On the web app's origin, where the person's session is: a one-time token for it, sent
       * to the preview's host to redeem, and only for a preview of a team the person is in;
       * anyone not signed in signs in first. Who may open the preview is decided again on its
       * host.
       */
      const start = Effect.fn("PreviewSignIn.start")(function* (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
      ) {
        const { searchParams } = new URL(httpServerRequest.url, authUrl);
        const label = searchParams.get("host") ?? "";
        const previewTarget = previewTargetOf(label);
        if (Option.isNone(previewTarget)) return notFoundPage();
        const headers = new Headers(httpServerRequest.headers);
        const signInPage = new URL("/sign-in", authUrl);
        signInPage.search = new URLSearchParams({ redirect: httpServerRequest.url }).toString();
        const person = yield* auth.personOf(headers);
        if (Option.isNone(person)) return HttpServerResponse.redirect(signInPage);
        // Another team's preview host, whose app could be anyone's, never gets a member's token.
        const { sandboxId } = previewTarget.value;
        const previewRoute = yield* routes.get(sandboxId);
        if (Option.isNone(previewRoute)) return notFoundPage();
        const isMember = yield* memberships.get(
          new Membership({
            userId: person.value,
            organizationId: previewRoute.value.organizationId,
          }),
        );
        if (!isMember) return forbiddenPage();
        const token = yield* auth.oneTimeTokenFor(headers);
        if (token === null) return HttpServerResponse.redirect(signInPage);
        // Sealed with its sandbox, so no other sandbox's host can redeem it.
        const signInToken = yield* auth.seal(
          { token, sandboxId },
          PREVIEW_SIGN_IN_PURPOSE,
          SIGN_IN_TOKEN_TIME_TO_LIVE,
        );
        const previewOrigin = `${previewUrl.protocol}//${label}.${previewUrl.host}`;
        const redeemUrl = new URL(SIGN_IN_PATH, previewOrigin);
        redeemUrl.search = new URLSearchParams({
          token: signInToken,
          path: pathOnHost(searchParams.get("path"), previewOrigin),
        }).toString();
        return HttpServerResponse.redirect(redeemUrl, { headers: { "cache-control": "no-store" } });
      });

      /** On the preview's host: a member's token, redeemed once, becomes the host's own cookie. */
      const redeem = Effect.fn("PreviewSignIn.redeem")(function* (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
      ) {
        const hostPreview = yield* previewOfHost(httpServerRequest);
        if (Option.isNone(hostPreview)) return notFoundPage();
        const { sandboxId, organizationId, previewOrigin } = hostPreview.value;
        const { searchParams } = new URL(httpServerRequest.url, previewOrigin);
        const path = pathOnHost(searchParams.get("path"), previewOrigin);
        const signInToken = decodeSignInToken(
          yield* auth.unseal(searchParams.get("token") ?? "", PREVIEW_SIGN_IN_PURPOSE),
        );
        if (Option.isNone(signInToken) || signInToken.value.sandboxId !== sandboxId) {
          return signInExpiredPage(path);
        }
        const userId = yield* auth.userOfOneTimeToken(signInToken.value.token);
        if (!isUserId(userId)) return signInExpiredPage(path);
        const isMember = yield* memberships.get(new Membership({ userId, organizationId }));
        if (!isMember) return forbiddenPage();
        const cookieValue = yield* auth.seal(
          { userId, sandboxId },
          PREVIEW_COOKIE_PURPOSE,
          COOKIE_TIME_TO_LIVE,
        );
        return yield* HttpServerResponse.redirect(path, {
          headers: { "cache-control": "no-store" },
        }).pipe(
          HttpServerResponse.setCookie(previewCookieName, cookieValue, {
            httpOnly: true,
            secure: previewUrl.protocol === "https:",
            sameSite: "lax",
            path: "/",
            maxAge: COOKIE_TIME_TO_LIVE,
          }),
          Effect.orDie,
        );
      });

      /**
       * Who may open the preview at `label`, before the preview sees the request: anyone on a
       * public one, as sbx; a member signed in with the preview's cookie or an API key on a
       * private one, as themself. Everyone else is answered here.
       */
      const admit = Effect.fn("PreviewSignIn.admit")(function* (
        httpServerRequest: HttpServerRequest.HttpServerRequest,
      ) {
        const asSbx = Admission.Admitted({ actor: Actor.Job() });
        const hostPreview = yield* previewOfHost(httpServerRequest);
        // No sandbox, nothing to keep private: the preview answers 404.
        if (Option.isNone(hostPreview)) return asSbx;
        const { label, sandboxId, organizationId, previewAccess } = hostPreview.value;
        if (previewAccess === PreviewAccesses.Public) return asSbx;
        const person = yield* personOf(httpServerRequest, sandboxId);
        if (Option.isNone(person)) {
          return Admission.Answered({ response: signInFirst(httpServerRequest, label) });
        }
        const isMember = yield* memberships.get(
          new Membership({ userId: person.value, organizationId }),
        );
        if (!isMember) return Admission.Answered({ response: forbiddenPage() });
        return Admission.Admitted({ actor: Actor.Person({ userId: person.value }) });
      });

      return { admit, redeem, start };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Auth.layer),
    Layer.provide(PreviewRouteCache.layer),
    Layer.provide(ServerConfig.layer),
  );
}
