/**
 * This oracle owns who may open a preview, over time: the access check every preview request
 * passes (`PreviewSignIn.admit`), the sign-in that gives a browser the preview host's cookie
 * (`start` on the web app's origin, `redeem` on the preview's host), and the data center's copies
 * of the sandbox's route and of a membership they read (`PreviewRouteCache`, `makeEdgeCached`).
 *
 * ```ts
 * admit(anyone), repository public            // → on to the preview, as sbx
 * admit(no cookie, a page), organization       // → 302 to <web origin>/api/previews/sign-in?host=<label>&path=…
 * admit(a member's cookie or API key)          // → on to the preview, as that member; a non-member's → 403
 * start(host=<label>, signed in as a member)  // → 302 to <label>'s /.sbx/sign-in, the token sealed with its sandbox
 * start(host=<another team's label>, signed in) // → 403, no token
 * redeem(a member's token sealed with this sandbox, path=/.//elsewhere) // → 302 to "/", with the host's cookie
 * redeem(a member's token sealed with another sandbox) // → 400
 * admit(anyone), 30 s after the repository became private // → sign in first, never on as sbx
 * ```
 *
 * The route is kept in the data center for 30 s while the app serves, and a membership for a
 * minute: how long may a preview made private still open for anyone, or a removed member still get
 * in? No longer than those, and a route read while the app wasn't serving is never kept at all.
 *
 * Three parts decide each answer: the route (whether the sandbox exists, the repository's preview
 * access, whether its app serves), the viewer (the preview's cookie, sealed for one person and one
 * sandbox, or a personal API key in `x-api-key`), and the copies (a route at most 30 s old and only
 * one read while serving, a membership at most a minute old).
 *
 * For every history of requests, changes of access, of serving, of membership, a deleted sandbox
 * and waits: each request's answer is the one some state the copies may still show decides, where
 * a public preview or no sandbox lets everyone on as sbx, and a private one lets on a member signed in
 * with the host's cookie or an API key, answers a non-member 403, and sends anyone else to sign in
 * when a browser opens a page and 401 otherwise (docs/design.md, "Who may open one", "Read once per
 * data center"). `start` sends a signed-out person to sign in first, and a one-time token only to
 * the host of a preview whose team the person is in (404 for no sandbox, 403 for anyone else),
 * sealed with that sandbox (PR #271). On the preview's host, only a token sealed with its own
 * sandbox counts (400 otherwise): a member's becomes the host's own cookie (HttpOnly, Secure,
 * SameSite=Lax, Path=/, 24 hours) and a redirect that never leaves the host as a browser reads it,
 * so `/.//elsewhere.test/x`, which is `//elsewhere.test/x` once its dot segment goes, is `/`; a
 * stranger's gets 403, an unknown or used token 400.
 *
 * The model keeps the world's versions and, for each request, the set of answers the allowed copies
 * permit: the current state, any serving state that ended less than 30 s before, and any membership
 * that ended less than a minute before; `start` reads the same copies. The driver runs the real
 * `PreviewSignIn` and `PreviewRouteCache` on Effect's test clock, with an in-memory data center cache
 * on the same clock, and stands in for the database and Better Auth with fakes that read the world
 * as it is now: a session cookie or an API key names a person, a one-time token is redeemed for its
 * session's person, and `Auth.seal` keeps every claim, readable back only for its purpose. The
 * start's token is observed as `redeem` would read it: its purpose, its sandbox, and whom it
 * signs in. Another team's sandbox always serves, in an organization the member isn't in.
 *
 * Limits: when a request carries both a valid cookie and an API key of different people, either
 * person is allowed. The isolate's minute-long memory of an API key's person is not varied: keys are
 * never revoked here. Cookies expire after 24 hours, and a sign-in's token after a minute, by
 * `Auth.seal` and Better Auth, which the fakes do not model. A token is bound to its sandbox, not to
 * one of its hosts.
 */
import { ConnectionId, newId, OrganizationId, SandboxId, UserId } from "@sbx/contract";
import { Auth } from "@sbx/server/auth/Auth";
import { Actor, SandboxStore } from "@sbx/server/sandbox/SandboxStore";
import { ServerConfig } from "@sbx/server/ServerConfig";
import { differs, oracleProperty, pass, type Observation } from "@tanstack/oracles";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as fc from "fast-check";

import { loadedOrCrash } from "./loadedOrCrash.ts";

const PREVIEW_URL = "https://preview.test";
const AUTH_URL = "https://app.test";
const COOKIE = "__Host-sbx_preview";
const ROUTE_SECONDS = 30;
const MEMBERSHIP_SECONDS = 60;
const SANDBOX_ID = Schema.decodeSync(SandboxId)("sandbox_01kd6h8w3nf2t4m5q7r9s0v1x2");
/** Another team's sandbox, which always serves: the member isn't in its organization. */
const OTHER_SANDBOX_ID = Schema.decodeSync(SandboxId)("sandbox_01kd6h8w3nf2t4m5q7r9s0v1x3");
/** A well-formed sandbox id that names no sandbox. */
const MISSING_SANDBOX_ID = Schema.decodeSync(SandboxId)("sandbox_01kd6h8w3nf2t4m5q7r9s0v1x4");
const LABEL = `web-${SANDBOX_ID.slice(-26)}`;
const OTHER_LABEL = `web-${OTHER_SANDBOX_ID.slice(-26)}`;
const MISSING_LABEL = `web-${MISSING_SANDBOX_ID.slice(-26)}`;
const HOST = `${LABEL}.preview.test`;
const PREVIEW_ORIGIN = `https://${HOST}`;
const ORGANIZATION_ID = Schema.decodeSync(OrganizationId)(newId("organization"));
const OTHER_ORGANIZATION_ID = Schema.decodeSync(OrganizationId)(newId("organization"));
/** What `Auth.seal` seals a preview's cookie for, and what it seals a sign-in's token for. */
const COOKIE_PURPOSE = "sbx-preview-cookie";
const SIGN_IN_PURPOSE = "sbx-preview-sign-in";
const CONNECTION_ID = Schema.decodeSync(ConnectionId)(newId("connection"));
const PEOPLE = {
  member: Schema.decodeSync(UserId)(newId("user")),
  stranger: Schema.decodeSync(UserId)(newId("user")),
} as const;
type Person = keyof typeof PEOPLE;

const VIEWERS = [
  "anonymous",
  "cookie of the member",
  "cookie of a stranger",
  "member's cookie of another sandbox",
  "forged cookie",
  "key of the member",
  "key of a stranger",
  "unknown key",
  "stranger's cookie and the member's key",
  "member's cookie of another sandbox and the member's key",
  "member's cookie and a stranger's key",
] as const;
type Viewer = (typeof VIEWERS)[number];

const PATHS = [
  "/",
  "/p?q=1",
  "//elsewhere.test/x",
  "https://elsewhere.test/",
  "/a#b",
  "/\\elsewhere.test",
  "/.//elsewhere.test/x",
  "/a/..//elsewhere.test/x",
];

/**
 * The token a sign-in's redeem is given: the member's or a stranger's one-time token sealed with
 * this sandbox, as `start` sends it; the member's sealed with another sandbox, not sealed at all,
 * or sealed for the cookie's purpose; a one-time token already used; none.
 */
const TOKENS = [
  "the member's",
  "a stranger's",
  "the member's for another sandbox",
  "the member's, unsealed",
  "the member's, sealed as a cookie",
  "used",
  "missing",
] as const;
type Token = (typeof TOKENS)[number];

/** Whom `start`'s request is signed in to the web app as. */
const SESSIONS = ["signed out", "the member", "a stranger"] as const;
const WAITS = [1_000, 10_000, 29_000, 29_999, 30_000, 31_000, 59_999, 60_000, 61_000];

const step = fc.oneof(
  {
    arbitrary: fc.record({
      kind: fc.constant("request" as const),
      viewer: fc.constantFrom(...VIEWERS),
      method: fc.constantFrom("GET", "POST"),
      fetchMode: fc.constantFrom("navigate", "cors", "absent"),
      accept: fc.constantFrom("text/html", "*/*"),
      path: fc.constantFrom(...PATHS),
    }),
    weight: 6,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("access" as const),
      previewAccess: fc.constantFrom("public", "organization"),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("serving" as const), serving: fc.boolean() }),
    weight: 1,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("membership" as const), member: fc.boolean() }),
    weight: 1,
  },
  { arbitrary: fc.record({ kind: fc.constant("delete" as const) }), weight: 1 },
  {
    arbitrary: fc.record({
      kind: fc.constant("wait" as const),
      milliseconds: fc.constantFrom(...WAITS),
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("redeem" as const),
      token: fc.constantFrom(...TOKENS),
      path: fc.constantFrom(...PATHS),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("start" as const),
      label: fc.constantFrom(
        LABEL,
        OTHER_LABEL,
        MISSING_LABEL,
        "web-notanid",
        `elsewhere.test/${LABEL}`,
        "",
      ),
      session: fc.constantFrom(...SESSIONS),
      path: fc.constantFrom(...PATHS),
    }),
    weight: 2,
  },
);

const accessHistories = fc.record({
  previewAccess: fc.constantFrom("public", "organization"),
  steps: fc.array(step, { minLength: 1, maxLength: 16 }),
});
type AccessHistory = typeof accessHistories extends fc.Arbitrary<infer History> ? History : never;
type Step = AccessHistory["steps"][number];
type RequestStep = Extract<Step, { kind: "request" }>;

// ---------------------------------------------------------------------------------------------
// The model: the answers each request may get, from the world's versions alone.

type World = {
  readonly exists: boolean;
  readonly previewAccess: AccessHistory["previewAccess"];
  readonly serving: boolean;
  readonly member: boolean;
};

type Version = {
  readonly world: World;
  to: number | null;
  /** When a request last read the sandbox during this version: a copy comes only from a read. */
  readAt: number | null;
};

/** A person a viewer signs in as: by the host's cookie, else by API key (null for none). */
const cookiePersonOf = (viewer: Viewer): Person | null => {
  if (viewer === "cookie of the member" || viewer === "member's cookie and a stranger's key")
    return "member";
  if (viewer === "cookie of a stranger" || viewer === "stranger's cookie and the member's key")
    return "stranger";
  return null;
};
const keyPersonOf = (viewer: Viewer): Person | null => {
  if (viewer.includes("the member's key") || viewer === "key of the member") return "member";
  if (viewer === "key of a stranger" || viewer.includes("a stranger's key")) return "stranger";
  return null;
};

/** A browser opening a page: a GET that its fetch metadata, or else its Accept, says is a navigation. */
const isNavigation = (requestStep: RequestStep) => {
  if (requestStep.method !== "GET") return false;
  if (requestStep.fetchMode !== "absent") return requestStep.fetchMode === "navigate";
  return requestStep.accept === "text/html";
};

/**
 * Where a path sends the browser on the preview's host: the page it names, unless the redirect,
 * as a browser reads its Location against the host, would leave the host; then the root. Dot
 * segments can turn a path on the host into `//other.host`, which a browser reads as an origin.
 */
const pathOnHostOf = (path: string, origin: string) => {
  const target = new URL(path, origin);
  const location = `${target.pathname}${target.search}${target.hash}`;
  if (target.origin !== origin || new URL(location, origin).origin !== origin) return "/";
  return location;
};

/** A path on the host that dot segments turn into one a browser reads as another origin. */
const leavesByDotSegments = (path: string) => {
  const target = new URL(path, PREVIEW_ORIGIN);
  return (
    target.origin === PREVIEW_ORIGIN &&
    target.pathname !== "/" &&
    pathOnHostOf(path, PREVIEW_ORIGIN) === "/"
  );
};

/**
 * The preview hosts a sign-in can start for: this sandbox, another team's (which the member isn't
 * in), and a well-formed label that names no sandbox. Any other label names no preview's host.
 */
const HOSTS = new Map<string, "ours" | "another team's" | "no sandbox">([
  [LABEL, "ours"],
  [OTHER_LABEL, "another team's"],
  [MISSING_LABEL, "no sandbox"],
]);

const SESSION_PEOPLE = new Map<(typeof SESSIONS)[number], Person>([
  ["the member", "member"],
  ["a stranger", "stranger"],
]);

/** Whose one-time token a redeemed token carries, sealed for this sandbox's sign-in. */
const TOKEN_PEOPLE = new Map<Token, Person>([
  ["the member's", "member"],
  ["a stranger's", "stranger"],
]);
const NOT_THIS_SIGN_IN = new Set<Token>([
  "the member's for another sandbox",
  "the member's, unsealed",
  "the member's, sealed as a cookie",
]);

/** Whether a step reads this sandbox's route and a membership in its team. */
const readsTheSandbox = (givenStep: Step) => {
  if (givenStep.kind !== "start") return true;
  return HOSTS.get(givenStep.label) === "ours" && givenStep.session !== "signed out";
};

/** An answer of the access check: on to the preview as someone, or a response of its own. */
type Decision = {
  readonly admitted?: string;
  readonly person?: Person;
  readonly status?: number;
  readonly location?: object;
};

const signInFirst = (requestStep: RequestStep): Decision => {
  if (!isNavigation(requestStep)) return { status: 401 };
  return {
    status: 302,
    location: { at: `${AUTH_URL}/api/previews/sign-in`, host: LABEL, path: requestStep.path },
  };
};

/** What one state of the world decides for a request, with each person the viewer may be. */
const decisionsOf = (
  world: World,
  member: boolean,
  requestStep: RequestStep,
): ReadonlyArray<Decision> => {
  if (!world.exists || world.previewAccess === "public") return [{ admitted: "sbx" }];
  const cookiePerson = cookiePersonOf(requestStep.viewer);
  const keyPerson = keyPersonOf(requestStep.viewer);
  const people = [cookiePerson, keyPerson].filter((person) => person !== null);
  if (people.length === 0) return [signInFirst(requestStep)];
  return people.map((person) => {
    if (person === "member" && member) return { admitted: "person", person };
    return { status: 403 };
  });
};

/**
 * The states a copy may still show at `now`: the current one, and an earlier one that was read
 * while it held, could be kept, and was read less than `seconds` ago.
 */
const candidatesOf = (
  versions: ReadonlyArray<Version>,
  now: number,
  seconds: number,
  kept: (world: World) => boolean,
) =>
  versions.filter(
    (version) =>
      version.to === null ||
      (kept(version.world) && version.readAt !== null && version.readAt > now - seconds * 1_000),
  );

const uniqueByJson = <A>(values: ReadonlyArray<A>) => [
  ...new Map(values.map((value) => [JSON.stringify(value), value])).values(),
];

type StepExpected = {
  readonly allowed: ReadonlyArray<object>;
};

type Expected = {
  readonly steps: ReadonlyArray<StepExpected | null>;
  readonly states: ReadonlyArray<string>;
};

const redeemedCookieOf = () => ({
  name: COOKIE,
  claims: { userId: "member", sandboxId: SANDBOX_ID },
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
  maxAge: 86_400,
  domain: null,
});

const model = (accessHistory: AccessHistory): Expected => {
  const states = new Set<string>();
  let now = 0;
  const versions: Array<Version> = [
    {
      world: {
        exists: true,
        previewAccess: accessHistory.previewAccess,
        serving: true,
        member: true,
      },
      to: null,
      readAt: null,
    },
  ];
  let currentWorld: World = versions[0]?.world ?? {
    exists: false,
    previewAccess: "public",
    serving: false,
    member: false,
  };
  const current = () => currentWorld;
  const replaceWorld = (world: World) => {
    const last = versions.at(-1);
    if (last !== undefined) last.to = now;
    versions.push({ world, to: null, readAt: null });
    currentWorld = world;
  };
  const routeCandidates = () =>
    candidatesOf(versions, now, ROUTE_SECONDS, (world) => world.exists && world.serving).map(
      (version) => version.world,
    );
  const membershipCandidates = () =>
    uniqueByJson(
      candidatesOf(versions, now, MEMBERSHIP_SECONDS, () => true).map(
        (version) => version.world.member,
      ),
    );

  const expectedSteps = accessHistory.steps.map((given): StepExpected | null => {
    if (given.kind === "wait") {
      now += given.milliseconds;
      return null;
    }
    if (given.kind === "access") replaceWorld({ ...current(), previewAccess: given.previewAccess });
    if (given.kind === "serving") replaceWorld({ ...current(), serving: given.serving });
    if (given.kind === "membership") replaceWorld({ ...current(), member: given.member });
    if (given.kind === "delete") {
      states.add("the sandbox deleted");
      replaceWorld({ ...current(), exists: false });
    }
    if (
      given.kind === "access" ||
      given.kind === "serving" ||
      given.kind === "membership" ||
      given.kind === "delete"
    )
      return null;
    const routes = routeCandidates();
    const memberships = membershipCandidates();
    const currentVersion = versions.at(-1);
    if (currentVersion !== undefined && readsTheSandbox(given)) currentVersion.readAt = now;
    if (routes.length > 1) states.add("a request while an older route may still be kept");
    if (memberships.length > 1) states.add("a request while an older membership may still be kept");
    if (given.kind === "request") {
      const allowed = uniqueByJson(
        routes.flatMap((world) =>
          memberships.flatMap((member) => decisionsOf(world, member, given)),
        ),
      );
      if (current().previewAccess === "organization" && current().exists) {
        if (
          isNavigation(given) &&
          allowed.some((decision) => "status" in decision && decision.status === 302)
        )
          states.add("a page sent to sign in");
        if (cookiePersonOf(given.viewer) !== null && keyPersonOf(given.viewer) !== null)
          states.add("a cookie and a key of different people");
        if (given.viewer.includes("another sandbox")) states.add("a cookie of another sandbox");
      }
      if (allowed.length === 1 && routes.length === 1 && versions.length > 1)
        states.add("a request that only the current state decides");
      return { allowed };
    }
    if (given.kind === "redeem") {
      const path = pathOnHostOf(given.path, PREVIEW_ORIGIN);
      if (path !== given.path) states.add("a sign-in whose path would leave the host");
      if (leavesByDotSegments(given.path))
        states.add("a sign-in whose dot segments leave the host");
      if (NOT_THIS_SIGN_IN.has(given.token))
        states.add("a token not made for this sandbox's sign-in");
      const person = TOKEN_PEOPLE.get(given.token) ?? null;
      const allowed = uniqueByJson(
        routes.flatMap((world) =>
          memberships.map((member) => {
            if (!world.exists) return { status: 404 };
            if (person === null) return { status: 400 };
            if (person !== "member" || !member) return { status: 403 };
            states.add("a member signs in");
            return { status: 302, location: path, cookie: redeemedCookieOf() };
          }),
        ),
      );
      return { allowed };
    }
    const host = HOSTS.get(given.label);
    if (host === undefined) {
      states.add("a sign-in start for a host that is no preview's");
      return { allowed: [{ status: 404 }] };
    }
    const person = SESSION_PEOPLE.get(given.session);
    if (person === undefined) {
      states.add("a signed-out sign-in start");
      return {
        allowed: [
          { status: 302, location: { at: `${AUTH_URL}/sign-in`, redirect: startUrlOf(given) } },
        ],
      };
    }
    if (host === "no sandbox") {
      states.add("a sign-in start for a preview with no sandbox");
      return { allowed: [{ status: 404 }] };
    }
    if (host === "another team's") {
      states.add("a sign-in start by someone outside the team");
      return { allowed: [{ status: 403 }] };
    }
    const path = pathOnHostOf(given.path, PREVIEW_ORIGIN);
    if (leavesByDotSegments(given.path)) states.add("a sign-in whose dot segments leave the host");
    const allowed = uniqueByJson(
      routes.flatMap((world) =>
        memberships.map((member) => {
          if (!world.exists) {
            states.add("a sign-in start for a preview with no sandbox");
            return { status: 404 };
          }
          if (person !== "member" || !member) {
            states.add("a sign-in start by someone outside the team");
            return { status: 403 };
          }
          states.add("a sign-in start for a member");
          return {
            status: 302,
            location: {
              at: `${PREVIEW_ORIGIN}/.sbx/sign-in`,
              token: { sealedFor: SIGN_IN_PURPOSE, sandboxId: SANDBOX_ID, redeemsFor: person },
              path,
            },
          };
        }),
      ),
    );
    return { allowed };
  });
  return { steps: expectedSteps, states: [...states] };
};

const startUrlOf = (startStep: Extract<Step, { kind: "start" }>) =>
  `/api/previews/sign-in?${new URLSearchParams({ host: startStep.label, path: startStep.path }).toString()}`;

// ---------------------------------------------------------------------------------------------
// The driver: the real access check and caches, a world the fakes read as it is now.

const personOf = (userId: string) => {
  if (userId === PEOPLE.member) return "member";
  if (userId === PEOPLE.stranger) return "stranger";
  return userId;
};

/** The fake `Auth.seal`: every claim, readable back only for the purpose it was sealed for. */
const sealedOf = (purpose: string, claims: Readonly<Record<string, string>>) =>
  `sealed|${purpose}|${new URLSearchParams(claims).toString()}`;

/** The fake `Auth.unseal`: the claims, or null when the value wasn't sealed for this purpose. */
const unsealedOf = (value: string, purpose: string) => {
  const [mark, sealedFor, claims = ""] = value.split("|");
  if (mark !== "sealed" || sealedFor !== purpose) return null;
  return Object.fromEntries(new URLSearchParams(claims));
};

/** The fake `Auth.seal`'s cookie for a person on a sandbox. */
const sealed = (person: Person, sandboxId: string) =>
  sealedOf(COOKIE_PURPOSE, { userId: PEOPLE[person], sandboxId });

/** The token a redeem is given: a one-time token, sealed the way the history's step says. */
const signInTokenOf = (token: Token, oneTimeToken: string) => {
  if (token === "the member's, unsealed") return oneTimeToken;
  if (token === "the member's, sealed as a cookie")
    return sealedOf(COOKIE_PURPOSE, { token: oneTimeToken, sandboxId: SANDBOX_ID });
  if (token === "the member's for another sandbox")
    return sealedOf(SIGN_IN_PURPOSE, { token: oneTimeToken, sandboxId: OTHER_SANDBOX_ID });
  return sealedOf(SIGN_IN_PURPOSE, { token: oneTimeToken, sandboxId: SANDBOX_ID });
};

const cookieOf = (viewer: Viewer) => {
  if (viewer === "cookie of the member" || viewer === "member's cookie and a stranger's key")
    return sealed("member", SANDBOX_ID);
  if (viewer === "cookie of a stranger" || viewer === "stranger's cookie and the member's key")
    return sealed("stranger", SANDBOX_ID);
  if (viewer.includes("another sandbox")) return sealed("member", OTHER_SANDBOX_ID);
  if (viewer === "forged cookie") return "forged";
  return null;
};

/** Whom the web app's session cookie signs in, as the start's request sends it. */
const sessionPersonOf = (headers: Headers): Person | null => {
  const session = headers.get("cookie");
  if (session === "session=member") return "member";
  if (session === "session=stranger") return "stranger";
  return null;
};

const keyOf = (viewer: Viewer) => {
  const person = keyPersonOf(viewer);
  if (person !== null) return `key-${person}`;
  if (viewer === "unknown key") return "key-unknown";
  return null;
};

/**
 * A sign-in's token as `redeem` would read it: what it was sealed for, the sandbox sealed with it,
 * and whom Better Auth would redeem its one-time token for (null for no one). A token that isn't
 * sealed is shown as it is.
 */
const signInTokenSeenOf = (token: string, oneTimeTokens: ReadonlyMap<string, string>) => {
  const [, sealedFor] = token.split("|");
  const claims = unsealedOf(token, sealedFor ?? "");
  if (claims === null) return token;
  const userId = oneTimeTokens.get(claims.token ?? "");
  let redeemsFor: string | null = null;
  if (userId !== undefined) redeemsFor = personOf(userId);
  return { sealedFor, sandboxId: claims.sandboxId ?? null, redeemsFor };
};

/** A redirect's target: where it goes and the parameters the laws name. */
const locationSeenOf = (location: string, oneTimeTokens: ReadonlyMap<string, string>) => {
  const target = new URL(location, PREVIEW_ORIGIN);
  const at = `${target.origin}${target.pathname}`;
  if (target.origin !== PREVIEW_ORIGIN && target.origin !== AUTH_URL) return location;
  if (at === `${AUTH_URL}/api/previews/sign-in`)
    return { at, host: target.searchParams.get("host"), path: target.searchParams.get("path") };
  if (at === `${AUTH_URL}/sign-in`) return { at, redirect: target.searchParams.get("redirect") };
  if (at === `${PREVIEW_ORIGIN}/.sbx/sign-in`) {
    const token = target.searchParams.get("token");
    if (token === null) return { at, token, path: target.searchParams.get("path") };
    return {
      at,
      token: signInTokenSeenOf(token, oneTimeTokens),
      path: target.searchParams.get("path"),
    };
  }
  return location;
};

const responseSeenOf = (
  httpServerResponse: HttpServerResponse.HttpServerResponse,
  oneTimeTokens: ReadonlyMap<string, string>,
) => {
  const webResponse = HttpServerResponse.toWeb(httpServerResponse);
  const location = webResponse.headers.get("location");
  if (location === null) return { status: webResponse.status };
  const [setCookie] = webResponse.headers.getSetCookie();
  if (setCookie === undefined)
    return { status: webResponse.status, location: locationSeenOf(location, oneTimeTokens) };
  const [pair = "", ...attributes] = setCookie.split(";").map((part) => part.trim());
  const separator = pair.indexOf("=");
  const name = pair.slice(0, separator);
  const { userId = "", sandboxId = "" } =
    unsealedOf(decodeURIComponent(pair.slice(separator + 1)), COOKIE_PURPOSE) ?? {};
  const attribute = (attributeName: string) =>
    attributes.find((candidate) => candidate.toLowerCase().startsWith(attributeName));
  return {
    status: webResponse.status,
    location: locationSeenOf(location, oneTimeTokens),
    cookie: {
      name,
      claims: { userId: personOf(userId), sandboxId },
      httpOnly: attribute("httponly") !== undefined,
      secure: attribute("secure") !== undefined,
      sameSite: attribute("samesite")?.split("=")[1]?.toLowerCase() ?? null,
      path: attribute("path")?.split("=")[1] ?? null,
      maxAge: Number(attribute("max-age")?.split("=")[1] ?? Number.NaN),
      domain: attribute("domain") ?? null,
    },
  };
};

const configLayer = ConfigProvider.layer(
  ConfigProvider.fromUnknown({
    SBX_DATABASE_URL: "postgres://oracle",
    BETTER_AUTH_SECRET: "an oracle's secret that is long enough",
    BETTER_AUTH_URL: AUTH_URL,
    SBX_PREVIEW_URL: PREVIEW_URL,
    SBX_CONTROLLERS_KEY: "controllers",
  }),
);

const driver = async (
  accessHistory: AccessHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const loaded = await loadedOrCrash(() =>
    Promise.all([
      import("@sbx/server/cache/EdgeCache"),
      import("@sbx/server/preview/PreviewRouteCache"),
      import("@sbx/server/preview/PreviewSignIn"),
    ]),
  );
  if ("crashed" in loaded) {
    observe("steps", loaded);
    return;
  }
  const [{ EdgeCache }, { PreviewRouteCache }, { Admission, PreviewSignIn }] = loaded.modules;
  const world = {
    exists: true,
    previewAccess: accessHistory.previewAccess,
    serving: true,
    member: true,
  };
  let now = 0;
  let tokens = 0;
  const unusedTokens = new Map<string, string>();
  const kept = new Map<string, { readonly value: string; readonly until: number }>();
  const edgeCacheStore = {
    match: (url: string) => {
      const entry = kept.get(url);
      if (entry === undefined || now >= entry.until) return Promise.resolve(undefined);
      return Promise.resolve(entry.value);
    },
    put: (url: string, value: string, seconds: number) => {
      kept.set(url, { value, until: now + seconds * 1_000 });
      return Promise.resolve();
    },
    delete: (url: string) => {
      kept.delete(url);
      return Promise.resolve();
    },
  };
  const sandboxStore = Layer.mock(SandboxStore, {
    previewRouteOf: (sandboxId) =>
      Effect.sync(() => {
        const route = {
          sandboxId,
          organizationId: OTHER_ORGANIZATION_ID,
          connectionId: CONNECTION_ID,
          state: "running" as const,
          applicationState: "healthy" as const,
          externalId: "vm-2",
          revision: 1,
          sbxYaml: null,
          repositoryName: "another/app",
          previewAccess: "organization" as const,
          tunnel: null,
        };
        if (sandboxId === OTHER_SANDBOX_ID) return Option.some(route);
        if (sandboxId !== SANDBOX_ID || !world.exists) return Option.none();
        let applicationState: "healthy" | "starting" = "starting";
        if (world.serving) applicationState = "healthy";
        return Option.some({
          sandboxId,
          organizationId: ORGANIZATION_ID,
          connectionId: CONNECTION_ID,
          state: "running" as const,
          applicationState,
          externalId: "vm-1",
          revision: 1,
          sbxYaml: null,
          repositoryName: "acme/app",
          previewAccess: world.previewAccess,
          tunnel: null,
        });
      }),
  });
  const auth = Layer.mock(Auth, {
    verifications: {
      reserve: () => Effect.die("unused"),
      create: () => Effect.die("unused"),
      find: () => Effect.die("unused"),
      consume: () => Effect.die("unused"),
      delete: () => Effect.die("unused"),
    },
    seal: (claims, purpose) => Effect.succeed(sealedOf(purpose, claims)),
    unseal: (token, purpose) => Effect.sync(() => unsealedOf(token, purpose)),
    isMember: (userId, organizationId) =>
      Effect.sync(
        () => userId === PEOPLE.member && organizationId === ORGANIZATION_ID && world.member,
      ),
    // The web app's session (a cookie) or a personal API key, as Better Auth reads either.
    personOf: (headers) =>
      Effect.sync(() => {
        const person = sessionPersonOf(headers);
        if (person !== null) return Option.some(PEOPLE[person]);
        const key = headers.get("x-api-key");
        if (key === "key-member") return Option.some(PEOPLE.member);
        if (key === "key-stranger") return Option.some(PEOPLE.stranger);
        return Option.none<UserId>();
      }),
    // A one-time token stands for the session's person, and Better Auth redeems it for them.
    oneTimeTokenFor: (headers) =>
      Effect.sync(() => {
        const person = sessionPersonOf(headers);
        if (person === null) return null;
        tokens += 1;
        const token = `token-${tokens}`;
        unusedTokens.set(token, PEOPLE[person]);
        return token;
      }),
    userOfOneTimeToken: (token) =>
      Effect.sync(() => {
        const userId = unusedTokens.get(token) ?? null;
        unusedTokens.delete(token);
        return userId;
      }),
  });
  const signInLayer = PreviewSignIn.layerNoDeps.pipe(
    Layer.provide(PreviewRouteCache.layerNoDeps),
    Layer.provide(Layer.mergeAll(sandboxStore, auth)),
    Layer.provide(ServerConfig.layer),
    Layer.provide(configLayer),
  );
  const program = Effect.gen(function* () {
    const previewSignIn = yield* PreviewSignIn;
    const seen: Array<object | null> = [];
    for (const given of accessHistory.steps) {
      if (given.kind === "wait") {
        now += given.milliseconds;
        yield* TestClock.adjust(Duration.millis(given.milliseconds));
        seen.push(null);
        continue;
      }
      if (given.kind === "access") world.previewAccess = given.previewAccess;
      if (given.kind === "serving") world.serving = given.serving;
      if (given.kind === "membership") world.member = given.member;
      if (given.kind === "delete") world.exists = false;
      if (
        given.kind === "access" ||
        given.kind === "serving" ||
        given.kind === "membership" ||
        given.kind === "delete"
      ) {
        seen.push(null);
        continue;
      }
      if (given.kind === "request") {
        const headers = new Headers({ host: HOST, accept: given.accept });
        if (given.fetchMode !== "absent") headers.set("sec-fetch-mode", given.fetchMode);
        const cookie = cookieOf(given.viewer);
        if (cookie !== null) headers.set("cookie", `${COOKIE}=${cookie}`);
        const key = keyOf(given.viewer);
        if (key !== null) headers.set("x-api-key", key);
        const admission = yield* previewSignIn.admit(
          HttpServerRequest.fromWeb(
            new Request(`${PREVIEW_ORIGIN}${pathAsSent(given.path)}`, {
              method: given.method,
              headers,
            }),
          ).modify({ url: given.path }),
        );
        if (Admission.$is("Admitted")(admission)) {
          if (Actor.$is("Person")(admission.actor))
            seen.push({ admitted: "person", person: personOf(admission.actor.userId) });
          else seen.push({ admitted: "sbx" });
          continue;
        }
        seen.push(responseSeenOf(admission.response, unusedTokens));
        continue;
      }
      if (given.kind === "redeem") {
        const search = new URLSearchParams({ path: given.path });
        if (given.token !== "missing") {
          tokens += 1;
          const oneTimeToken = `token-${tokens}`;
          const person = TOKEN_PEOPLE.get(given.token);
          // Every token but a used one carries a one-time token Better Auth would still redeem.
          if (given.token !== "used") unusedTokens.set(oneTimeToken, PEOPLE[person ?? "member"]);
          search.set("token", signInTokenOf(given.token, oneTimeToken));
        }
        const redeemed = yield* previewSignIn.redeem(
          HttpServerRequest.fromWeb(
            new Request(`${PREVIEW_ORIGIN}/.sbx/sign-in?${search.toString()}`, {
              headers: { host: HOST },
            }),
          ),
        );
        seen.push(responseSeenOf(redeemed, unusedTokens));
        continue;
      }
      const headers = new Headers();
      const person = SESSION_PEOPLE.get(given.session);
      if (person !== undefined) headers.set("cookie", `session=${person}`);
      const started = yield* previewSignIn.start(
        HttpServerRequest.fromWeb(new Request(`${AUTH_URL}${startUrlOf(given)}`, { headers })),
      );
      seen.push(responseSeenOf(started, unusedTokens));
    }
    return seen;
  }).pipe(
    Effect.provideService(EdgeCache, edgeCacheStore),
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the driver is this program's entry point
    Effect.provide(Layer.mergeAll(signInLayer, TestClock.layer())),
  );
  try {
    observe("steps", await Effect.runPromise(program));
  } catch (error) {
    // A mutant that breaks the check is an observation the check rejects, not a crash.
    observe("steps", { crashed: String(error) });
  }
};

/** The request line a browser sends for a path: a URL a browser can't send is sent as its root. */
const pathAsSent = (path: string) => {
  if (path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\")) return path;
  return "/";
};

// ---------------------------------------------------------------------------------------------
// The check, and the histories that reach each edge.

const observed = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value;

const firstStepOutside = (
  law: string,
  actual: unknown,
  expected: Expected,
  kinds: ReadonlyArray<Step["kind"]>,
  accessHistory: AccessHistory,
) => {
  if (!Array.isArray(actual))
    return differs("steps", law, actual, expected.steps, "no steps were recorded") ?? pass;
  for (const [index, owed] of expected.steps.entries()) {
    const given = accessHistory.steps[index];
    if (owed === null || given === undefined || !kinds.includes(given.kind)) continue;
    const answer: unknown = actual[index];
    const allowed = owed.allowed.some(
      (candidate) => differs("", "", answer, candidate) === undefined,
    );
    if (!allowed)
      return (
        differs(
          `step ${index}`,
          law,
          answer,
          owed.allowed,
          "the answer is none that a state the copies may still show allows",
        ) ?? pass
      );
  }
  return pass;
};

const requestOf = (viewer: Viewer, overrides: Partial<RequestStep> = {}): Step => ({
  kind: "request",
  viewer,
  method: "GET",
  fetchMode: "navigate",
  accept: "text/html",
  path: "/p?q=1",
  ...overrides,
});
const waitFor = (milliseconds: number): Step => ({ kind: "wait", milliseconds });

const constructed = [
  {
    name: "made private: before and after 30 s",
    enters: [
      "a request while an older route may still be kept",
      "a request that only the current state decides",
      "a page sent to sign in",
    ],
    build: (): AccessHistory => ({
      previewAccess: "public",
      steps: [
        requestOf("anonymous"),
        { kind: "access", previewAccess: "organization" },
        waitFor(29_999),
        requestOf("anonymous"),
        waitFor(1_000),
        requestOf("anonymous"),
        requestOf("anonymous", { fetchMode: "cors" }),
      ],
    }),
  },
  {
    name: "a route read while the app wasn't serving",
    enters: ["a request that only the current state decides"],
    build: (): AccessHistory => ({
      previewAccess: "public",
      steps: [
        { kind: "serving", serving: false },
        requestOf("anonymous"),
        { kind: "access", previewAccess: "organization" },
        waitFor(1_000),
        requestOf("anonymous"),
      ],
    }),
  },
  {
    name: "a member removed: before and after a minute",
    enters: ["a request while an older membership may still be kept"],
    build: (): AccessHistory => ({
      previewAccess: "organization",
      steps: [
        requestOf("key of the member"),
        { kind: "membership", member: false },
        waitFor(59_999),
        requestOf("key of the member"),
        waitFor(1_000),
        requestOf("key of the member"),
        requestOf("cookie of the member"),
      ],
    }),
  },
  {
    name: "the sandbox deleted",
    enters: ["the sandbox deleted"],
    build: (): AccessHistory => ({
      previewAccess: "organization",
      steps: [requestOf("anonymous"), { kind: "delete" }, waitFor(31_000), requestOf("anonymous")],
    }),
  },
  {
    name: "cookies of other sandboxes and other people",
    enters: ["a cookie of another sandbox", "a cookie and a key of different people"],
    build: (): AccessHistory => ({
      previewAccess: "organization",
      steps: [
        requestOf("member's cookie of another sandbox"),
        requestOf("member's cookie of another sandbox and the member's key"),
        requestOf("stranger's cookie and the member's key"),
        requestOf("member's cookie and a stranger's key"),
        requestOf("forged cookie", { method: "POST" }),
      ],
    }),
  },
  {
    name: "sign in, whatever the path",
    enters: [
      "a member signs in",
      "a sign-in whose path would leave the host",
      "a sign-in whose dot segments leave the host",
    ],
    build: (): AccessHistory => ({
      previewAccess: "organization",
      steps: [
        { kind: "redeem", token: "the member's", path: "//elsewhere.test/x" },
        { kind: "redeem", token: "the member's", path: "/a#b" },
        { kind: "redeem", token: "the member's", path: "/.//elsewhere.test/x" },
        { kind: "redeem", token: "a stranger's", path: "/" },
        { kind: "redeem", token: "used", path: "/" },
      ],
    }),
  },
  {
    name: "tokens not made for this sandbox's sign-in",
    enters: ["a token not made for this sandbox's sign-in"],
    build: (): AccessHistory => ({
      previewAccess: "organization",
      steps: [
        { kind: "redeem", token: "the member's for another sandbox", path: "/p?q=1" },
        { kind: "redeem", token: "the member's, unsealed", path: "/p?q=1" },
        { kind: "redeem", token: "the member's, sealed as a cookie", path: "/p?q=1" },
        { kind: "redeem", token: "missing", path: "/" },
      ],
    }),
  },
  {
    name: "sign-in starts",
    enters: [
      "a sign-in start for a host that is no preview's",
      "a signed-out sign-in start",
      "a sign-in start for a member",
      "a sign-in start by someone outside the team",
      "a sign-in start for a preview with no sandbox",
      "a sign-in whose dot segments leave the host",
    ],
    build: (): AccessHistory => ({
      previewAccess: "organization",
      steps: [
        { kind: "start", label: `elsewhere.test/${LABEL}`, session: "the member", path: "/" },
        { kind: "start", label: LABEL, session: "signed out", path: "/p?q=1" },
        { kind: "start", label: LABEL, session: "the member", path: "https://elsewhere.test/" },
        { kind: "start", label: LABEL, session: "the member", path: "/a/..//elsewhere.test/x" },
        { kind: "start", label: LABEL, session: "a stranger", path: "/" },
        { kind: "start", label: OTHER_LABEL, session: "the member", path: "/" },
        { kind: "start", label: MISSING_LABEL, session: "the member", path: "/" },
      ],
    }),
  },
  {
    name: "a sign-in start after the member is removed, then the sandbox deleted",
    enters: [
      "a sign-in start for a member",
      "a sign-in start by someone outside the team",
      "a sign-in start for a preview with no sandbox",
      "a request while an older membership may still be kept",
      "a request while an older route may still be kept",
    ],
    build: (): AccessHistory => ({
      previewAccess: "public",
      steps: [
        { kind: "start", label: LABEL, session: "the member", path: "/" },
        { kind: "membership", member: false },
        waitFor(1_000),
        { kind: "start", label: LABEL, session: "the member", path: "/" },
        waitFor(60_000),
        { kind: "start", label: LABEL, session: "the member", path: "/" },
        { kind: "membership", member: true },
        { kind: "delete" },
        { kind: "start", label: LABEL, session: "the member", path: "/" },
        waitFor(31_000),
        { kind: "start", label: LABEL, session: "the member", path: "/" },
      ],
    }),
  },
];

const histories = {
  arbitrary: accessHistories,
  states: [
    "a request while an older route may still be kept",
    "a request while an older membership may still be kept",
    "a request that only the current state decides",
    "a page sent to sign in",
    "a cookie of another sandbox",
    "a cookie and a key of different people",
    "the sandbox deleted",
    "a member signs in",
    "a sign-in whose path would leave the host",
    "a sign-in start for a host that is no preview's",
    "a signed-out sign-in start",
    "a sign-in start for a member",
    "a sign-in start by someone outside the team",
    "a sign-in start for a preview with no sandbox",
    "a sign-in whose dot segments leave the host",
    "a token not made for this sandbox's sign-in",
  ],
  runs: 60,
  fixedSeeds: [1],
  constructed,
};

const corruptStep = (trace: ReadonlyArray<Observation>, index: number, answer: object) =>
  trace.map((observation) => {
    if (observation.checkpoint !== "steps" || !Array.isArray(observation.value)) return observation;
    return {
      ...observation,
      value: observation.value.map((seen: object | null, position: number) => {
        if (position === index) return answer;
        return seen;
      }),
    };
  });

oracleProperty({
  id: "preview/access",
  owns: [
    "apps/server/src/preview/PreviewSignIn.ts",
    "apps/server/src/preview/PreviewRouteCache.ts",
    "apps/server/src/cache/EdgeCache.ts",
  ],
  law: {
    statement:
      "For every history of requests, changes of preview access, of serving, of membership, a deleted sandbox and waits, each request's answer is one that some state the copies may still show decides: the current state, a state read while the app served that ended less than 30 s before, or a membership that ended less than a minute before. A public preview or no sandbox lets everyone on as sbx; a private one lets on a member signed in with this sandbox's cookie or an API key as themself, answers a non-member 403, and sends anyone else to sign in when a browser opens a page and 401 otherwise.",
    authority:
      'docs/design.md, "Who may open one" (public, or members signed in; the cookie names the person and the sandbox; checked against the organization\'s members on every request, cached for a minute, then a 403) and "What a request does" (kept in the data center\'s cache for 30 s while the app serves; a change of preview access is seen within 30 s, a removed member within a minute); PreviewSignIn.ts (admit: anyone on a public one, as sbx; a browser opening a page can be sent to sign in, any other request gets a 401); PreviewRouteCache.ts (only a serving sandbox\'s route is kept).',
    limits:
      "When a request carries a valid cookie and an API key of different people, either person is allowed. API keys are never revoked here. The cookie's 24-hour lifetime is Auth.seal's and is not modelled.",
  },
  histories,
  model: (accessHistory) => model(accessHistory),
  reached: (_accessHistory, _trace, expected) => expected.states,
  driver,
  check: (accessHistory, observations, expected) =>
    firstStepOutside(
      "access",
      observed(observations, "steps"),
      expected,
      ["request"],
      accessHistory,
    ),
  calibrations: [
    {
      name: "a private preview opened for anyone after 30 s",
      law: "access",
      history: { constructed: "made private: before and after 30 s" },
      corrupt: (trace) => corruptStep(trace, 5, { admitted: "sbx" }),
    },
    {
      name: "a removed member let in after a minute",
      law: "access",
      history: { constructed: "a member removed: before and after a minute" },
      corrupt: (trace) => corruptStep(trace, 5, { admitted: "person", person: "member" }),
    },
  ],
});

oracleProperty({
  id: "preview/sign-in",
  owns: ["apps/server/src/preview/PreviewSignIn.ts"],
  law: {
    statement:
      "For every sign-in, starting it on the web app's origin answers 404 for a host that names no preview, sends a signed-out person to sign in first, answers 404 when the preview's sandbox is gone and 403 when the person isn't a member of its team (as the copies of the route and the membership may still show them), and otherwise redirects to /.sbx/sign-in on that preview's own host with the member's one-time token sealed with that sandbox, and the path kept on the host. Redeeming on the preview's host a token sealed with this sandbox answers, for a member's one-time token, a redirect to the path asked for, or to / when the redirect would leave the host as a browser reads it (a path that dot segments turn into //other.host included), with the host's own cookie naming the member and this sandbox (HttpOnly, Secure, SameSite=Lax, Path=/, no Domain, 24 hours); a stranger's or a removed member's (within the membership's minute) 403; a token sealed with another sandbox, sealed for another purpose, not sealed, unknown or used 400; no sandbox 404.",
    authority:
      'PR #271, merged by the repository\'s owner: 7feafacd "Mint a preview sign-in only for a member, and bind it to its sandbox" (the start refuses a preview of a team the person isn\'t in; the token travels sealed with its sandbox, so no other sandbox\'s host redeems it) and 1840b9a8 "Send a sign-in\'s path starting with // to the preview\'s root" (a dot segment passed the same-origin check and left //other.host as the path, which the redirect followed off the preview domain); PreviewSignIn.ts (start: "only for a preview of a team the person is in", "Another team\'s preview host, whose app could be anyone\'s, never gets a member\'s token", "Sealed with its sandbox, so no other sandbox\'s host can redeem it"; pathOnHost: "anything that would leave it is the root instead"); docs/design.md, "Who may open one" (the sign-in flow: a one-time token, redeemed once, a member gets Set-Cookie __Host-sbx_preview: this host only, HttpOnly, Secure, SameSite=Lax, Path=/, for 24 hours; the token only ever goes to a preview\'s own host); RFC 6265bis §4.1.3.2 (__Host- cookies have no Domain and Path=/).',
    limits:
      "The one-time token's minute at Better Auth and the sealed token's minute at Auth.seal are not modelled: the fakes never expire them. A token is bound to its sandbox, not to one host of it: another port's host of the same sandbox redeems it, as it does the cookie.",
  },
  histories,
  model: (accessHistory) => model(accessHistory),
  reached: (_accessHistory, _trace, expected) => expected.states,
  driver,
  check: (accessHistory, observations, expected) =>
    firstStepOutside(
      "sign-in",
      observed(observations, "steps"),
      expected,
      ["redeem", "start"],
      accessHistory,
    ),
  calibrations: [
    {
      name: "a token minted for someone outside the team",
      law: "sign-in",
      history: { constructed: "sign-in starts" },
      corrupt: (trace) =>
        corruptStep(trace, 4, {
          status: 302,
          location: {
            at: `${PREVIEW_ORIGIN}/.sbx/sign-in`,
            token: { sealedFor: SIGN_IN_PURPOSE, sandboxId: SANDBOX_ID, redeemsFor: "stranger" },
            path: "/",
          },
        }),
    },
    {
      name: "another team's preview host given the member's token",
      law: "sign-in",
      history: { constructed: "sign-in starts" },
      corrupt: (trace) =>
        corruptStep(trace, 5, {
          status: 302,
          location: `https://${OTHER_LABEL}.preview.test/.sbx/sign-in?token=one-time&path=%2F`,
        }),
    },
    {
      name: "a start's token not sealed with its sandbox",
      law: "sign-in",
      history: { constructed: "sign-in starts" },
      corrupt: (trace) =>
        corruptStep(trace, 2, {
          status: 302,
          location: { at: `${PREVIEW_ORIGIN}/.sbx/sign-in`, token: "token-1", path: "/" },
        }),
    },
    {
      name: "a token sealed with another sandbox redeemed here",
      law: "sign-in",
      history: { constructed: "tokens not made for this sandbox's sign-in" },
      corrupt: (trace) =>
        corruptStep(trace, 0, { status: 302, location: "/p?q=1", cookie: redeemedCookieOf() }),
    },
    {
      name: "a path that dot segments turn into //other.host",
      law: "sign-in",
      history: { constructed: "sign in, whatever the path" },
      corrupt: (trace) =>
        corruptStep(trace, 2, {
          status: 302,
          location: "//elsewhere.test/x",
          cookie: redeemedCookieOf(),
        }),
    },
    {
      name: "a sign-in that leaves the host",
      law: "sign-in",
      history: { constructed: "sign in, whatever the path" },
      corrupt: (trace) =>
        corruptStep(trace, 0, {
          status: 302,
          location: "//elsewhere.test/x",
          cookie: redeemedCookieOf(),
        }),
    },
  ],
});
