import type { CaptureResult, PostHog } from "posthog-js";

/** sbx's PostHog project. The key is public: every page that runs PostHog sends it. */
const POSTHOG_PROJECT_KEY: string = "phc_wiovMKkPgJFBbb8fUHhDo5ur4wkqzsdWX9U8iLcny6Ug";
/** The landing page's Worker forwards this path to PostHog (apps/site/src/ingest-proxy.ts). */
const POSTHOG_HOST = "https://getsbx.com/ingest";

/**
 * Only production's own pages ask: never staging, a preview, a developer's machine or the landing
 * page's build, which renders it without a window. Nobody is asked until the project's key is set.
 */
export const analyticsRuns =
  POSTHOG_PROJECT_KEY !== "" &&
  typeof window !== "undefined" &&
  /^((www|app)\.)?getsbx\.com$/.test(window.location.hostname);

/** Kept on getsbx.com itself, so one answer covers the landing page and the app. */
const CONSENT_COOKIE = "sbx_analytics";
const CONSENT_COOKIE_DOMAIN = "getsbx.com";

/**
 * What the cookie holds once someone accepts. Plain `accepted` came from a banner that didn't
 * mention session recordings, so whoever has it is asked again; a `declined` stands.
 */
const ACCEPTED = "accepted-recordings";

type ConsentAnswer = "accepted" | "declined";

const storedAnswer = (): ConsentAnswer | undefined => {
  const cookie = document.cookie
    .split("; ")
    .find((entry) => entry.startsWith(`${CONSENT_COOKIE}=`));
  if (cookie === `${CONSENT_COOKIE}=${ACCEPTED}`) return "accepted";
  if (cookie === `${CONSENT_COOKIE}=declined`) return "declined";
  return undefined;
};

/**
 * Links that sign someone in or prove an address: a password reset's token, an invitation's key,
 * an agent link, a device code, Polar's customer session. PostHog keeps every page's URL, so they
 * never reach it. A signed-out visitor's `redirect` holds the page they came from, encoded, so it
 * goes whole.
 */
const SECRET_PARAMETERS = ["token", "key", "user_code", "customer_session_token", "redirect"];
const SECRET_IN_URL = new RegExp(
  `(\\/agent-links\\/)[^/?#\\s"]+|([?&](?:${SECRET_PARAMETERS.join("|")})=)[^&#\\s"]*`,
  "g",
);

const redactSecrets = (text: string) =>
  text.replace(
    SECRET_IN_URL,
    (_match, path?: string, parameter?: string) => `${path ?? parameter ?? ""}redacted`,
  );

const withoutSecrets = (event: CaptureResult | null) => {
  if (event === null) return null;
  for (const properties of [event.properties, event.$set, event.$set_once]) {
    if (properties === undefined) continue;
    for (const [name, value] of Object.entries(properties)) {
      if (typeof value === "string") properties[name] = redactSecrets(value);
      // Heatmaps and web vitals nest the page's URL, as a key too. A recording is redacted as made.
      if (typeof value === "object" && value !== null && event.event !== "$snapshot") {
        properties[name] = JSON.parse(redactSecrets(JSON.stringify(value)));
      }
    }
  }
  return event;
};

let posthog: Promise<PostHog> | undefined;
/** Who is signed in: PostHog keys a person by the id, which never changes, and shows their email. */
type AnalyticsUser = {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly createdAt: Date;
};
let signedInUser: AnalyticsUser | undefined;

const identify = (postHog: PostHog, analyticsUser: AnalyticsUser) =>
  postHog.identify(
    analyticsUser.id,
    { email: analyticsUser.email, name: analyticsUser.name },
    { signed_up_at: analyticsUser.createdAt.toISOString() },
  );

/**
 * What a person did in the app, once sbx answered it, for the product dashboard. Their names are
 * PostHog's, lowercase and in the past tense. Nothing here holds a key, a secret or a name a person
 * typed: only ids of sbx's own lists (a provider, a service, a plan) and counts.
 */
export type AnalyticsEvent =
  | "sign up started"
  | "github sign-in started"
  | "repository added"
  | "recipe saved"
  | "sandbox created"
  | "sandbox paused"
  | "sandbox resumed"
  | "sandbox restarted"
  | "sandbox deleted"
  | "provider connected"
  | "service connected"
  | "coding agent connected"
  | "teammate invited"
  | "checkout started"
  | "team checkout started"
  | "cli login approved"
  | "signed in"
  | "signed out"
  | "invitation accepted"
  | "invitation declined"
  | "invitation revoked"
  | "member removed"
  | "member role changed"
  | "template built"
  | "template refreshed"
  | "repository setting changed"
  | "repository removed"
  | "repository variables saved"
  | "base image built"
  | "provider removed"
  | "service removed"
  | "coding agent removed"
  | "agent email linked"
  | "github linked"
  | "github unlinked"
  | "service resource reset"
  | "service resource deleted"
  | "cleanup retried"
  | "cleanup dismissed"
  | "billing portal opened"
  | "connect command copied"
  | "ssh command copied"
  | "agent prompt copied"
  | "preview url copied";

export const captureAnalyticsEvent = (
  analyticsEvent: AnalyticsEvent,
  properties?: Record<string, string | number | boolean>,
) => {
  void posthog?.then((client) => client.capture(analyticsEvent, properties));
};

/** PostHog's script is fetched only once someone accepts, so nothing of it runs before. */
const startPostHog = () => {
  posthog ??= import("posthog-js").then((module) => {
    module.posthog.init(POSTHOG_PROJECT_KEY, {
      api_host: POSTHOG_HOST,
      ui_host: "https://us.posthog.com",
      defaults: "2026-08-30",
      person_profiles: "identified_only",
      session_recording: {
        // PostHog asks `maskInputFn` only about inputs it would mask, so it has to mask them all.
        maskAllInputs: true,
        // Keys and secrets stay hidden even while revealed: their inputs carry `data-secret`.
        maskInputFn: (text, element) => {
          if (
            element?.getAttribute("type") === "password" ||
            element?.hasAttribute("data-secret")
          ) {
            return "*".repeat(text.length);
          }
          return text;
        },
        // A process's log is the person's own app talking, and may print its keys.
        maskTextSelector: "[role=log]",
        // `before_send` doesn't reach inside a recording: its links and requests are redacted here.
        maskAttributeFn: (_name, value) => redactSecrets(value),
        maskCapturedNetworkRequestFn: (request) => ({
          ...request,
          name: redactSecrets(request.name ?? ""),
        }),
        // Requests carry the keys people save; PostHog's project settings can't turn these on.
        recordHeaders: false,
        recordBody: false,
      },
      cross_subdomain_cookie: true,
      before_send: withoutSecrets,
      // What PostHog sends without `before_send`: the first URL it saw, with each flags request
      // and in the person's properties. sbx uses no flags, and PostHog masks these parameters in
      // the URLs it records itself. Not `advanced_disable_flags`: it also skips the project's
      // settings, without which PostHog never starts a recording.
      advanced_disable_feature_flags: true,
      mask_personal_data_properties: true,
      custom_personal_data_properties: SECRET_PARAMETERS,
    });
    if (signedInUser !== undefined) identify(module.posthog, signedInUser);
    return module.posthog;
  });
};

let consent = { asking: analyticsRuns && storedAnswer() === undefined };
const listeners = new Set<() => void>();

const setAsking = (asking: boolean) => {
  consent = { asking };
  for (const listener of listeners) listener();
};

export const subscribeToConsent = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const consentSnapshot = () => consent;

export const openCookieSettings = () => setAsking(analyticsRuns);

export const answerConsent = (consentAnswer: ConsentAnswer) => {
  let cookieValue: string = consentAnswer;
  if (consentAnswer === "accepted") cookieValue = ACCEPTED;
  document.cookie = `${CONSENT_COOKIE}=${cookieValue}; Domain=${CONSENT_COOKIE_DOMAIN}; Path=/; Max-Age=31536000; Secure; SameSite=Lax`;
  setAsking(false);
  if (consentAnswer === "accepted") {
    startPostHog();
    return;
  }
  // Withdrawing consent stops PostHog and drops the identifier it stored.
  void posthog?.then((client) => {
    client.opt_out_capturing();
    client.set_config({ disable_persistence: true });
  });
};

/** The replay of this visit, for a feedback note; none without consent or off production. */
export const sessionReplayUrl = async () => {
  if (posthog === undefined) return undefined;
  const client = await posthog;
  if (!client.sessionRecordingStarted()) return undefined;
  return client.get_session_replay_url({ withTimestamp: true, timestampLookBack: 60 });
};

export const identifyAnalyticsUser = (analyticsUser: AnalyticsUser) => {
  signedInUser = analyticsUser;
  void posthog?.then((client) => identify(client, analyticsUser));
};

export const forgetAnalyticsUser = () => {
  signedInUser = undefined;
  void posthog?.then((client) => client.reset());
};

if (analyticsRuns && storedAnswer() === "accepted") startPostHog();
