/**
 * This oracle owns what sbx stores from a delivery to its GitHub App's webhook,
 * `POST /api/github/events` (`GitHubEvents.receiveEvent`): whether it is stored, and the
 * `GitHubApply` job it becomes, including who the pull request's event says vouches for its head.
 *
 * ```ts
 * receiveEvent(signedWith(secret), "pull_request", { action: "synchronize", sender: 7 }) // → stored: PullRequestChanged, pushedBy 7, queue repository:<id>
 * receiveEvent(signedWith(secret), "pull_request", { action: "labeled", label: "preview", sender: 7 }) // → stored: labeledBy 7
 * receiveEvent(signedWith(otherSecret), "pull_request", …) // → GitHubEventNotVerified, nothing stored
 * receiveEvent(signedWith(secret), "ping", …)             // → answered, nothing stored
 * ```
 *
 * Anyone can post to the webhook's URL. If a forged `synchronize` were stored, its `sender` would
 * vouch for whatever head it names, and a member's push would start a sandbox on an attacker's
 * commit: so what makes a delivery GitHub's, and which field of it vouches?
 *
 * The signature: GitHub sends `X-Hub-Signature-256: sha256=` and the lowercase hex HMAC-SHA256 of
 * the raw body under the webhook's secret ("Validating webhook deliveries", GitHub's docs). The
 * delivery id, `X-GitHub-Delivery`, keys the job, so a redelivery stores one job. The voucher: only a
 * `labeled` event for the `preview` label names who labeled, and only a `synchronize` names who
 * pushed; every other action names nobody, so the job asks GitHub's activity instead.
 *
 * The laws. For every delivery, it is stored only when the App has a webhook secret, the signature
 * is exactly GitHub's for its body and that secret, and it has a delivery id; otherwise it fails
 * `GitHubEventNotVerified` and stores nothing (AGENTS.md, Sign-in: "`GitHubEvents` checks
 * `X-Hub-Signature-256` against `SBX_GITHUB_WEBHOOK_SECRET` and only stores the event"). For every
 * verified delivery, the job stored is the one its event says: a `pull_request` event with an action
 * that can change a sandbox becomes `PullRequestChanged` with `labeledBy` the sender exactly when it
 * labeled `preview` and `pushedBy` the sender exactly when it is a `synchronize`; installation,
 * repository, default-branch push and revoked-authorization events become theirs; anything else is
 * answered and not stored. Each job is keyed by the delivery id in the queue of the installation,
 * repository or person it is about, with no organization (`github/messages.ts`, `GitHubEvents.ts`'s
 * doc comments; docs/design.md, "Pull request sandboxes").
 *
 * The model computes the stored job, encoded as the outbox stores it, from the payload object and
 * the signature's kind, never from production. The driver builds the real `GitHubEvents` with a
 * mocked `ServerConfig` (the App's webhook secret) and `Outbox` (recording each `enqueue`), signs the
 * body with Node's HMAC as GitHub would, or doesn't, and observes how `receiveEvent` ended and what
 * it stored. Histories are sequences of deliveries of every event kind sbx handles and two it
 * doesn't, with valid, missing, foreign, stale-body, unprefixed and uppercase signatures.
 *
 * Limits: a signed body sbx can't decode is a defect (500), and the model says only that it dies.
 * That the comparison takes constant time is not observable here.
 */
import * as Crypto from "node:crypto";

import { PREVIEW_LABEL } from "@sbx/contract";
import { Outbox } from "@sbx/server/outbox/Outbox";
import { ServerConfig } from "@sbx/server/ServerConfig";
import { differs, oracleProperty, type Observation, pass } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as fc from "fast-check";

import { endingOf, loadOwned } from "./access-fakes.ts";

const SECRET = "the-apps-webhook-secret";
const OTHER_SECRET = "someone-elses-secret";

const SIGNATURES = [
  "valid",
  "absent",
  "other secret",
  "signed another body",
  "no prefix",
  "uppercase hex",
] as const;
type SignatureKind = (typeof SIGNATURES)[number];

/** Whether this sbx has a GitHub App, and whether that App has a webhook secret. */
const SECRET_CONFIGURATIONS = ["secret", "no secret", "no app"] as const;
type SecretConfiguration = (typeof SECRET_CONFIGURATIONS)[number];

const githubId = fc.integer({ min: 1, max: 5 });
const commit = fc.constantFrom("a1", "b2", "c3");

const generatedPullRequest = fc.record({
  number: fc.integer({ min: 1, max: 3 }),
  state: fc.constantFrom("open", "closed"),
  user: fc.option(fc.record({ id: githubId, login: fc.constantFrom("ana", "ben") })),
  labels: fc.array(fc.record({ name: fc.constantFrom(PREVIEW_LABEL, "bug") }), { maxLength: 2 }),
  head: fc.record({
    ref: fc.constantFrom("feature", "fix"),
    sha: commit,
    repo: fc.option(fc.record({ id: githubId })),
  }),
  base: fc.record({ repo: fc.record({ id: githubId }) }),
});

const PULL_REQUEST_ACTIONS = [
  "opened",
  "reopened",
  "synchronize",
  "labeled",
  "unlabeled",
  "closed",
  "edited",
  "assigned",
] as const;

const generatedDelivery = fc.oneof(
  fc.record({
    event: fc.constant("pull_request"),
    payload: fc.record({
      action: fc.constantFrom(...PULL_REQUEST_ACTIONS),
      pull_request: generatedPullRequest,
      label: fc.option(fc.record({ name: fc.constantFrom(PREVIEW_LABEL, "bug") }), {
        nil: undefined,
      }),
      sender: fc.record({ id: githubId }),
      repository: fc.record({ id: githubId }),
    }),
  }),
  fc.record({
    event: fc.constantFrom("installation", "installation_repositories"),
    payload: fc.record({
      action: fc.constantFrom("created", "deleted", "suspend", "unsuspend", "added", "removed"),
      installation: fc.record({ id: githubId }),
    }),
  }),
  fc.record({
    event: fc.constant("repository"),
    payload: fc.record({
      action: fc.constantFrom("deleted", "renamed", "edited", "privatized", "transferred"),
      installation: fc.option(fc.record({ id: githubId }), { nil: undefined }),
      repository: fc.record({
        id: githubId,
        name: fc.constantFrom("app", "web"),
        owner: fc.record({ login: fc.constantFrom("acme", "ana") }),
        default_branch: fc.constantFrom("main", "trunk"),
        private: fc.boolean(),
      }),
    }),
  }),
  fc.record({
    event: fc.constant("push"),
    payload: fc.record({
      ref: fc.constantFrom("refs/heads/main", "refs/heads/feature", "refs/tags/main"),
      after: commit,
      deleted: fc.boolean(),
      repository: fc.record({ id: githubId, default_branch: fc.constantFrom("main", "trunk") }),
    }),
  }),
  fc.record({
    event: fc.constant("github_app_authorization"),
    payload: fc.record({
      action: fc.constantFrom("revoked", "granted"),
      sender: fc.record({ id: githubId }),
    }),
  }),
  fc.record({
    event: fc.constantFrom("ping", "issues"),
    payload: fc.record({ zen: fc.constantFrom("Keep it logically awesome.") }),
  }),
);

const generatedSignedDelivery = fc.record({
  delivery: generatedDelivery,
  signature: fc.oneof(
    { arbitrary: fc.constant<SignatureKind>("valid"), weight: 4 },
    fc.constantFrom<SignatureKind>(...SIGNATURES),
  ),
  deliveryId: fc.oneof(
    { arbitrary: fc.constantFrom<string>("delivery-1", "delivery-2"), weight: 5 },
    fc.constant<string>(""),
  ),
  /**
   * A signed body that isn't what sbx reads, which GitHub would never send: cut short, or without
   * one of the fields sbx reads (by its index in `readPathsOf`).
   */
  damage: fc.oneof(
    { arbitrary: fc.constant(null), weight: 12 },
    fc.constant("truncated"),
    fc.integer({ min: 0, max: 6 }),
  ),
});

const eventsHistories = fc.record({
  secretConfiguration: fc.oneof(
    { arbitrary: fc.constant<SecretConfiguration>("secret"), weight: 6 },
    fc.constantFrom<SecretConfiguration>(...SECRET_CONFIGURATIONS),
  ),
  deliveries: fc.array(generatedSignedDelivery, { minLength: 1, maxLength: 8 }),
});
type EventsHistory = typeof eventsHistories extends fc.Arbitrary<infer History> ? History : never;
type SignedDelivery = EventsHistory["deliveries"][number];
type Delivery = SignedDelivery["delivery"];

/** The fields of each event that sbx reads, as GitHub's payloads name them. */
const readPathsOf = (delivery: Delivery): ReadonlyArray<ReadonlyArray<string>> => {
  const { event, payload } = delivery;
  if (event === "pull_request" && "pull_request" in payload) {
    const paths = [["action"], ["pull_request"], ["sender", "id"], ["repository", "id"]];
    if (payload.label !== undefined) paths.push(["label", "name"]);
    return paths;
  }
  if (event === "repository" && "repository" in payload) {
    const paths = [
      ["action"],
      ["repository", "id"],
      ["repository", "name"],
      ["repository", "owner", "login"],
      ["repository", "default_branch"],
      ["repository", "private"],
    ];
    if (payload.installation !== undefined) paths.push(["installation", "id"]);
    return paths;
  }
  if (event === "installation" || event === "installation_repositories") {
    return [["action"], ["installation", "id"]];
  }
  if (event === "push") {
    return [
      ["ref"],
      ["after"],
      ["deleted"],
      ["repository", "id"],
      ["repository", "default_branch"],
    ];
  }
  if (event === "github_app_authorization") return [["action"], ["sender", "id"]];
  return [];
};

/** The field a damaged delivery lacks, if it lacks one. */
const droppedPathOf = (signedDelivery: SignedDelivery) => {
  if (typeof signedDelivery.damage !== "number") return undefined;
  const paths = readPathsOf(signedDelivery.delivery);
  return paths[signedDelivery.damage % Math.max(paths.length, 1)];
};

const isDamaged = (signedDelivery: SignedDelivery) =>
  signedDelivery.damage === "truncated" || droppedPathOf(signedDelivery) !== undefined;

const withoutPath = (json: Schema.Json, path: ReadonlyArray<string>): Schema.Json => {
  const [key, ...rest] = path;
  if (key === undefined || json === null || typeof json !== "object" || Array.isArray(json)) {
    return json;
  }
  return Object.fromEntries(
    Object.entries(json).flatMap(([entryKey, entryValue]): Array<[string, Schema.Json]> => {
      if (entryKey !== key) return [[entryKey, entryValue]];
      if (rest.length === 0) return [];
      return [[entryKey, withoutPath(entryValue, rest)]];
    }),
  );
};

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const bodyOf = (signedDelivery: SignedDelivery) => {
  const body = JSON.stringify(signedDelivery.delivery.payload);
  if (signedDelivery.damage === "truncated") return body.slice(0, -1);
  const droppedPath = droppedPathOf(signedDelivery);
  if (droppedPath === undefined) return body;
  return JSON.stringify(withoutPath(decodeJson(body), droppedPath));
};

/** GitHub's `X-Hub-Signature-256`, as its docs describe it, or the generated way of getting it wrong. */
const hexOf = (secret: string, signedBody: string) =>
  Crypto.createHmac("sha256", secret).update(signedBody).digest("hex");

const signatureHeaderOf = (signedDelivery: SignedDelivery, body: string) => {
  switch (signedDelivery.signature) {
    case "valid":
      return `sha256=${hexOf(SECRET, body)}`;
    case "absent":
      return null;
    case "other secret":
      return `sha256=${hexOf(OTHER_SECRET, body)}`;
    case "signed another body":
      return `sha256=${hexOf(SECRET, `${body} `)}`;
    case "no prefix":
      return hexOf(SECRET, body);
    case "uppercase hex":
      return `sha256=${hexOf(SECRET, body).toUpperCase()}`;
  }
};

/** What a stored job holds, as the outbox stores it. */
type StoredJob = {
  readonly kind: string;
  readonly queue: string;
  readonly deduplicationKey: string;
  readonly organizationId: string | null;
  readonly payload: object | Schema.Json;
};

type DeliveryOutcome =
  | { readonly kind: "refused" }
  | { readonly kind: "answered" }
  | { readonly kind: "died" }
  | { readonly kind: "stored"; readonly job: StoredJob };

const isPullRequestChange = Schema.is(
  Schema.Literals(["opened", "reopened", "synchronize", "labeled", "unlabeled", "closed"]),
);

/** The events a `GitHubApply` job holds, as it encodes them. */
const PullRequestChanged = Schema.TaggedStruct("PullRequestChanged", {
  githubRepositoryId: Schema.Int,
  pullRequest: Schema.Json,
  labeledBy: Schema.NullOr(Schema.Int),
  pushedBy: Schema.NullOr(Schema.Int),
});
const RepositoryDeleted = Schema.TaggedStruct("RepositoryDeleted", {
  installationId: Schema.Int,
  githubRepositoryId: Schema.Int,
});
const RepositoryChanged = Schema.TaggedStruct("RepositoryChanged", {
  installationId: Schema.Int,
  facts: Schema.Struct({
    githubId: Schema.Int,
    owner: Schema.String,
    name: Schema.String,
    defaultBranch: Schema.String,
    private: Schema.Boolean,
  }),
});
const InstallationChanged = Schema.TaggedStruct("InstallationChanged", {
  installationId: Schema.Int,
});
const InstallationDeleted = Schema.TaggedStruct("InstallationDeleted", {
  installationId: Schema.Int,
});
const DefaultBranchPushed = Schema.TaggedStruct("DefaultBranchPushed", {
  githubRepositoryId: Schema.Int,
  defaultBranch: Schema.String,
  head: Schema.String,
});
const AuthorizationRevoked = Schema.TaggedStruct("AuthorizationRevoked", {
  githubUserId: Schema.Int,
});

/** The event a verified delivery is about, as `GitHubApply` encodes it, with its queue; none for no job. */
const eventOf = (
  delivery: Delivery,
): {
  readonly queue: string;
  readonly gitHubEvent: object;
  /** Whom a pull request's event names as vouching for its head. */
  readonly voucher?: "labeler" | "pusher" | "nobody";
} | null => {
  if (delivery.event === "pull_request" && "pull_request" in delivery.payload) {
    const { action, pull_request, label, sender, repository } = delivery.payload;
    if (!isPullRequestChange(action)) return null;
    let labeledBy: number | null = null;
    if (action === "labeled" && label?.name === PREVIEW_LABEL) labeledBy = sender.id;
    let pushedBy: number | null = null;
    if (action === "synchronize") pushedBy = sender.id;
    let voucher: "labeler" | "pusher" | "nobody" = "nobody";
    if (labeledBy !== null) voucher = "labeler";
    if (pushedBy !== null) voucher = "pusher";
    return {
      voucher,
      queue: `repository:${repository.id}`,
      gitHubEvent: PullRequestChanged.make({
        githubRepositoryId: repository.id,
        pullRequest: pull_request,
        labeledBy,
        pushedBy,
      }),
    };
  }
  if (delivery.event === "repository" && "repository" in delivery.payload) {
    const { installation, action, repository } = delivery.payload;
    if (installation === undefined) return null;
    if (action === "deleted") {
      return {
        queue: `repository:${repository.id}`,
        gitHubEvent: RepositoryDeleted.make({
          installationId: installation.id,
          githubRepositoryId: repository.id,
        }),
      };
    }
    return {
      queue: `repository:${repository.id}`,
      gitHubEvent: RepositoryChanged.make({
        installationId: installation.id,
        facts: {
          githubId: repository.id,
          owner: repository.owner.login,
          name: repository.name,
          defaultBranch: repository.default_branch,
          private: repository.private,
        },
      }),
    };
  }
  if ("installation" in delivery.payload && "action" in delivery.payload) {
    const { installation, action } = delivery.payload;
    if (installation === undefined || action === "suspend") return null;
    const queue = `installation:${installation.id}`;
    if (action === "deleted") {
      return { queue, gitHubEvent: InstallationDeleted.make({ installationId: installation.id }) };
    }
    return { queue, gitHubEvent: InstallationChanged.make({ installationId: installation.id }) };
  }
  if (delivery.event === "push" && "ref" in delivery.payload) {
    const { ref, after, deleted, repository } = delivery.payload;
    if (deleted || ref !== `refs/heads/${repository.default_branch}`) return null;
    return {
      queue: `repository:${repository.id}`,
      gitHubEvent: DefaultBranchPushed.make({
        githubRepositoryId: repository.id,
        defaultBranch: repository.default_branch,
        head: after,
      }),
    };
  }
  if (delivery.event === "github_app_authorization" && "sender" in delivery.payload) {
    const { action, sender } = delivery.payload;
    if (action !== "revoked") return null;
    return {
      queue: `user:${sender.id}`,
      gitHubEvent: AuthorizationRevoked.make({ githubUserId: sender.id }),
    };
  }
  return null;
};

const isHandledEvent = Schema.is(
  Schema.Literals([
    "installation",
    "installation_repositories",
    "repository",
    "push",
    "pull_request",
    "github_app_authorization",
  ]),
);

const outcomeOf = (
  secretConfiguration: SecretConfiguration,
  signedDelivery: SignedDelivery,
): DeliveryOutcome => {
  if (
    secretConfiguration !== "secret" ||
    signedDelivery.signature !== "valid" ||
    signedDelivery.deliveryId === ""
  ) {
    return { kind: "refused" };
  }
  if (!isHandledEvent(signedDelivery.delivery.event)) return { kind: "answered" };
  if (isDamaged(signedDelivery)) return { kind: "died" };
  const event = eventOf(signedDelivery.delivery);
  if (event === null) return { kind: "answered" };
  return {
    kind: "stored",
    job: {
      kind: "GitHubApply",
      queue: event.queue,
      deduplicationKey: signedDelivery.deliveryId,
      organizationId: null,
      payload: { gitHubEvent: event.gitHubEvent },
    },
  };
};

type Expected = {
  readonly outcomes: ReadonlyArray<DeliveryOutcome>;
  readonly states: ReadonlyArray<string>;
};

const statesOf = (eventsHistory: EventsHistory, outcomes: ReadonlyArray<DeliveryOutcome>) => {
  const states = new Set<string>();
  for (const [index, deliveryOutcome] of outcomes.entries()) {
    const signedDelivery = eventsHistory.deliveries[index];
    if (signedDelivery === undefined) continue;
    if (deliveryOutcome.kind === "refused" && signedDelivery.signature !== "valid") {
      states.add(`refused: ${signedDelivery.signature}`);
    }
    if (deliveryOutcome.kind === "refused" && eventsHistory.secretConfiguration !== "secret") {
      states.add("refused: no webhook secret");
    }
    if (deliveryOutcome.kind === "died") states.add("a signed delivery sbx can't read");
    if (deliveryOutcome.kind !== "stored") continue;
    const voucher = eventOf(signedDelivery.delivery)?.voucher;
    if (voucher === "labeler") states.add("a labeler vouches");
    if (voucher === "pusher") states.add("a pusher vouches");
    if (voucher === "nobody") states.add("a pull request event names nobody");
  }
  return [...states];
};

const model = (eventsHistory: EventsHistory): Expected => {
  const outcomes = eventsHistory.deliveries.map((signedDelivery) =>
    outcomeOf(eventsHistory.secretConfiguration, signedDelivery),
  );
  return { outcomes, states: statesOf(eventsHistory, outcomes) };
};

const githubAppOf = (secretConfiguration: SecretConfiguration) => {
  if (secretConfiguration === "no app") return Option.none();
  let webhookSecret = Option.none<Redacted.Redacted>();
  if (secretConfiguration === "secret") webhookSecret = Option.some(Redacted.make(SECRET));
  return Option.some({
    slug: "sbx-test",
    clientId: "client",
    clientSecret: Redacted.make("client-secret"),
    privateKey: Redacted.make("private-key"),
    webhookSecret,
  });
};

const configOf = (secretConfiguration: SecretConfiguration) =>
  Layer.mock(ServerConfig)({
    port: 8080,
    databaseUrl: Redacted.make("postgres://unused"),
    authSecret: Redacted.make("auth-secret"),
    authUrl: new URL("http://sbx.test"),
    authTrustedOrigins: [],
    apiUrl: new URL("http://sbx.test"),
    previewUrl: new URL("http://sbx.test"),
    githubApp: githubAppOf(secretConfiguration),
    controllersKey: Redacted.make("controllers-key"),
    signUpAllowlist: [],
  });

const StoredJobSeen = Schema.Struct({
  kind: Schema.String,
  queue: Schema.String,
  deduplicationKey: Schema.String,
  organizationId: Schema.NullOr(Schema.String),
  payload: Schema.Json,
});

const deliver = async (
  secretConfiguration: SecretConfiguration,
  signedDelivery: SignedDelivery,
) => {
  const storedJobs: Array<typeof StoredJobSeen.Type> = [];
  const outbox = Layer.mock(Outbox)({
    maxAttempts: 5,
    enqueue: (outboxJob, job) =>
      Schema.encodeEffect(Schema.toCodecJson(outboxJob.payload))(job.payload).pipe(
        Effect.orDie,
        Effect.map((payload) => {
          storedJobs.push({
            kind: outboxJob.kind,
            queue: job.queue,
            deduplicationKey: job.deduplicationKey,
            organizationId: job.organizationId,
            payload,
          });
        }),
      ),
  });
  const body = bodyOf(signedDelivery);
  const signature = signatureHeaderOf(signedDelivery, body);
  let headers = Headers.fromInput({
    "x-github-event": signedDelivery.delivery.event,
    "x-github-delivery": signedDelivery.deliveryId,
  });
  if (signature !== null) headers = Headers.set(headers, "x-hub-signature-256", signature);
  const githubEventsModule = await loadOwned(() => import("@sbx/server/github/api/GitHubEvents"));
  if ("crashed" in githubEventsModule) {
    return { ending: "died", failure: githubEventsModule.crashed, stored: storedJobs };
  }
  const { GitHubEvents } = githubEventsModule;
  const ending = await endingOf(
    GitHubEvents.use((githubEvents) => githubEvents.receiveEvent({ headers, body })),
    GitHubEvents.layerNoDeps.pipe(
      Layer.provide(Layer.mergeAll(configOf(secretConfiguration), outbox)),
    ),
  );
  return { ending: ending.kind, failure: failureOf(ending), stored: storedJobs };
};

const failureOf = (ending: { readonly kind: string; readonly tag?: string }) => ending.tag ?? null;

const driver = async (
  eventsHistory: EventsHistory,
  observe: (checkpoint: string, value: Awaited<ReturnType<typeof deliver>>) => void,
) => {
  for (const [index, signedDelivery] of eventsHistory.deliveries.entries()) {
    // One delivery after another, as GitHub's are answered.
    // oxlint-disable-next-line no-await-in-loop -- each delivery is its own request, in order
    observe(`delivery ${index}`, await deliver(eventsHistory.secretConfiguration, signedDelivery));
  }
};

/** What the trace shows for one delivery, as an outcome. */
const seenOutcomeOf = (
  value: Observation["value"],
): DeliveryOutcome | { readonly unreadable: Observation["value"] } => {
  if (!Schema.is(DeliverySeen)(value)) return { unreadable: value };
  if (value.ending === "died") return { kind: "died" };
  if (
    value.ending === "failed" &&
    value.failure === "GitHubEventNotVerified" &&
    value.stored.length === 0
  ) {
    return { kind: "refused" };
  }
  const [job, ...more] = value.stored;
  if (value.ending === "succeeded" && job === undefined) return { kind: "answered" };
  if (value.ending === "succeeded" && job !== undefined && more.length === 0) {
    return { kind: "stored", job };
  }
  return { unreadable: value };
};

const DeliverySeen = Schema.Struct({
  ending: Schema.Literals(["succeeded", "failed", "died"]),
  failure: Schema.NullOr(Schema.String),
  stored: Schema.Array(StoredJobSeen),
});

const compareDeliveries = (
  law: string,
  observations: ReadonlyArray<Observation>,
  expected: Expected,
  project: (
    deliveryOutcome: DeliveryOutcome | { readonly unreadable: Observation["value"] },
  ) => object,
) => {
  for (const [index, owed] of expected.outcomes.entries()) {
    const seen = observations.find((observation) => observation.checkpoint === `delivery ${index}`);
    const difference = differs(
      `delivery ${index}`,
      law,
      project(seenOutcomeOf(seen?.value)),
      project(owed),
    );
    if (difference !== undefined) return difference;
  }
  return pass;
};

/** The signature law's view: stored or not. */
const storedOrNot = (
  deliveryOutcome: DeliveryOutcome | { readonly unreadable: Observation["value"] },
) => {
  if ("unreadable" in deliveryOutcome) return deliveryOutcome;
  return { stored: deliveryOutcome.kind === "stored", refused: deliveryOutcome.kind === "refused" };
};

const whole = (deliveryOutcome: DeliveryOutcome | { readonly unreadable: Observation["value"] }) =>
  deliveryOutcome;

const deliveryOf = (
  delivery: Delivery,
  signatureKind: SignatureKind = "valid",
  deliveryId = "delivery-1",
): SignedDelivery => ({ delivery, signature: signatureKind, deliveryId, damage: null });

type PullRequestPayload = Extract<Delivery, { readonly event: "pull_request" }>["payload"];

const pullRequestValue: PullRequestPayload["pull_request"] = {
  number: 1,
  state: "open",
  user: { id: 3, login: "ana" },
  labels: [{ name: PREVIEW_LABEL }],
  head: { ref: "feature", sha: "a1", repo: { id: 1 } },
  base: { repo: { id: 1 } },
};

const pullRequestDelivery = (
  action: (typeof PULL_REQUEST_ACTIONS)[number],
  labelName?: PullRequestPayload["pull_request"]["labels"][number]["name"],
): Delivery => {
  let label: PullRequestPayload["label"];
  if (labelName !== undefined) label = { name: labelName };
  return {
    event: "pull_request",
    payload: {
      action,
      pull_request: pullRequestValue,
      label,
      sender: { id: 2 },
      repository: { id: 1 },
    },
  };
};

const constructed = [
  {
    name: "a forged synchronize",
    enters: [
      "refused: absent",
      "refused: other secret",
      "refused: signed another body",
      "refused: no prefix",
      "refused: uppercase hex",
      "a pusher vouches",
    ],
    build: (): EventsHistory => ({
      secretConfiguration: "secret",
      deliveries: SIGNATURES.map((signatureKind) =>
        deliveryOf(pullRequestDelivery("synchronize"), signatureKind),
      ),
    }),
  },
  {
    name: "labels, preview and another",
    enters: ["a labeler vouches", "a pull request event names nobody"],
    build: (): EventsHistory => ({
      secretConfiguration: "secret",
      deliveries: [
        deliveryOf(pullRequestDelivery("labeled", PREVIEW_LABEL)),
        deliveryOf(pullRequestDelivery("labeled", "bug")),
        deliveryOf(pullRequestDelivery("unlabeled", PREVIEW_LABEL)),
        deliveryOf(pullRequestDelivery("opened")),
        deliveryOf(pullRequestDelivery("edited")),
      ],
    }),
  },
  {
    name: "an App without a webhook secret",
    enters: ["refused: no webhook secret"],
    build: (): EventsHistory => ({
      secretConfiguration: "no secret",
      deliveries: [deliveryOf(pullRequestDelivery("synchronize"))],
    }),
  },
  {
    name: "no App at all",
    enters: ["refused: no webhook secret"],
    build: (): EventsHistory => ({
      secretConfiguration: "no app",
      deliveries: [deliveryOf(pullRequestDelivery("labeled", PREVIEW_LABEL))],
    }),
  },
  {
    name: "a signed delivery without its id",
    enters: ["a pusher vouches"],
    build: (): EventsHistory => ({
      secretConfiguration: "secret",
      deliveries: [
        deliveryOf(pullRequestDelivery("synchronize"), "valid", ""),
        deliveryOf(pullRequestDelivery("synchronize")),
      ],
    }),
  },
  {
    name: "every other event",
    enters: [],
    build: (): EventsHistory => ({
      secretConfiguration: "secret",
      deliveries: [
        deliveryOf({
          event: "installation",
          payload: { action: "deleted", installation: { id: 1 } },
        }),
        deliveryOf({
          event: "installation",
          payload: { action: "suspend", installation: { id: 1 } },
        }),
        deliveryOf({
          event: "installation_repositories",
          payload: { action: "added", installation: { id: 2 } },
        }),
        deliveryOf({
          event: "repository",
          payload: {
            action: "renamed",
            installation: { id: 1 },
            repository: {
              id: 4,
              name: "app",
              owner: { login: "acme" },
              default_branch: "main",
              private: true,
            },
          },
        }),
        deliveryOf({
          event: "push",
          payload: {
            ref: "refs/heads/main",
            after: "b2",
            deleted: false,
            repository: { id: 4, default_branch: "main" },
          },
        }),
        deliveryOf({
          event: "github_app_authorization",
          payload: { action: "revoked", sender: { id: 5 } },
        }),
        deliveryOf({ event: "ping", payload: { zen: "Keep it logically awesome." } }),
      ],
    }),
  },
];

const damagedConstructed = {
  name: "signed deliveries sbx can't read",
  enters: ["a signed delivery sbx can't read"],
  build: (): EventsHistory => ({
    secretConfiguration: "secret",
    deliveries: [
      { ...deliveryOf(pullRequestDelivery("edited")), damage: 2 },
      { ...deliveryOf(pullRequestDelivery("labeled", "bug")), damage: 4 },
      { ...deliveryOf(pullRequestDelivery("opened")), damage: "truncated" },
      {
        ...deliveryOf({
          event: "installation",
          payload: { action: "created", installation: { id: 1 } },
        }),
        damage: 1,
      },
      {
        ...deliveryOf({
          event: "repository",
          payload: {
            action: "edited",
            installation: { id: 1 },
            repository: {
              id: 4,
              name: "app",
              owner: { login: "acme" },
              default_branch: "main",
              private: false,
            },
          },
        }),
        damage: 3,
      },
      {
        ...deliveryOf({
          event: "github_app_authorization",
          payload: { action: "granted", sender: { id: 5 } },
        }),
        damage: 1,
      },
    ],
  }),
};

const histories = {
  arbitrary: eventsHistories,
  states: [
    "refused: absent",
    "refused: other secret",
    "refused: signed another body",
    "refused: no prefix",
    "refused: uppercase hex",
    "refused: no webhook secret",
    "a labeler vouches",
    "a pusher vouches",
    "a pull request event names nobody",
    "a signed delivery sbx can't read",
  ],
  runs: 60,
  fixedSeeds: [1],
  constructed: [...constructed, damagedConstructed],
  bases: 2,
};

const forgeFirstRefusal = (trace: ReadonlyArray<Observation>) => {
  const refusal = trace.find((observation) => {
    const deliveryOutcome = seenOutcomeOf(observation.value);
    return "kind" in deliveryOutcome && deliveryOutcome.kind === "refused";
  });
  return trace.map((observation) => {
    if (observation !== refusal || !Schema.is(DeliverySeen)(observation.value)) return observation;
    return {
      ...observation,
      value: {
        ending: "succeeded",
        failure: null,
        stored: [
          {
            kind: "GitHubApply",
            queue: "repository:1",
            deduplicationKey: "delivery-1",
            organizationId: null,
            payload: {},
          },
        ],
      },
    };
  });
};

oracleProperty({
  id: "access/github-signature",
  owns: [
    "apps/server/src/github/api/GitHubEvents.ts",
    "apps/server/src/connection/provider/signatures.ts#sameSignature",
  ],
  law: {
    statement:
      "For every delivery to the App's webhook, sbx stores a job only when the App has a webhook secret, X-Hub-Signature-256 is exactly 'sha256=' and the lowercase hex HMAC-SHA256 of the raw body under that secret, and X-GitHub-Delivery is there; any other delivery fails GitHubEventNotVerified and stores nothing.",
    authority:
      "GitHub's docs, 'Validating webhook deliveries' (the header is the HMAC hex digest of the payload with the secret, prefixed sha256=); AGENTS.md, Sign-in ('GitHubEvents checks X-Hub-Signature-256 against SBX_GITHUB_WEBHOOK_SECRET and only stores the event ... keyed by X-GitHub-Delivery').",
    limits: "That the comparison takes constant time is not observed.",
  },
  histories,
  model,
  reached: (_eventsHistory, _trace, expected) => expected.states,
  driver,
  check: (_eventsHistory, observations, expected) =>
    compareDeliveries("signature", observations, expected, storedOrNot),
  calibrations: [
    {
      name: "a forged synchronize stored",
      law: "signature",
      history: { constructed: "a forged synchronize" },
      corrupt: forgeFirstRefusal,
    },
  ],
});

oracleProperty({
  id: "access/github-event-stored",
  owns: ["apps/server/src/github/api/GitHubEvents.ts", "apps/server/src/github/messages.ts"],
  law: {
    statement:
      "For every verified delivery, the job stored is GitHubApply keyed by the delivery id, with no organization, in the queue of what it is about, holding the event the delivery says: a pull_request opened, reopened, synchronize, labeled, unlabeled or closed becomes PullRequestChanged with labeledBy the sender exactly when it labeled 'preview' and pushedBy the sender exactly when it is a synchronize; installation, repository, default-branch push and revoked-authorization events become theirs; anything else is answered and not stored, and a body sbx can't read is a defect.",
    authority:
      "docs/design.md, 'Pull request sandboxes' and 'The App's webhook'; AGENTS.md, Sign-in ('as a GitHubEvent in a GitHubApply job keyed by X-GitHub-Delivery, in the queue of the installation, repository or person it is about (installation:<id>, repository:<id>, user:<id>)'; 'a member vouches for it: they pushed it (the synchronize event's sender, else GitHub's activity for the branch) or added the label'); GitHubEvents.ts's and messages.ts's doc comments.",
    limits:
      "Payloads hold only the fields sbx reads; what GitHub adds besides is dropped by decoding and not generated.",
  },
  histories,
  model,
  reached: (_eventsHistory, _trace, expected) => expected.states,
  driver,
  check: (_eventsHistory, observations, expected) =>
    compareDeliveries("stored event", observations, expected, whole),
  calibrations: [
    {
      name: "a labeler who didn't label preview",
      law: "stored event",
      history: { constructed: "labels, preview and another" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (
            observation.checkpoint !== "delivery 1" ||
            !Schema.is(DeliverySeen)(observation.value)
          ) {
            return observation;
          }
          return {
            ...observation,
            value: {
              ...observation.value,
              stored: observation.value.stored.map((job) => ({
                ...job,
                payload: { gitHubEvent: { labeledBy: 2 } },
              })),
            },
          };
        }),
    },
  ],
});
