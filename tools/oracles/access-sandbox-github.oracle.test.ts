/**
 * This oracle owns which GitHub token a sandbox's `sbx-github` gets for git and `gh`
 * (`GitHub.sandboxAccess`, behind `POST /api/sandboxes/github-token`), and that the token it hands
 * out is never the person's own.
 *
 * ```ts
 * sandboxAccess(creator, repository) // → their token scoped to this one repository, when linked and able to push
 * sandboxAccess(creator, repository) // → the App's token for it, when GitHub won't scope theirs
 * sandboxAccess(creator, repository) // → the App's read-only token and a note, when they can't push or aren't linked
 * sandboxAccess(null, repository)    // → the App's read-only token and a note: a pull request's sandbox
 * ```
 *
 * The VM holds whatever token sbx gives it, and any member can change the recipe that runs there.
 * So when GitHub refuses to narrow a person's token, why doesn't sbx fall back to their own token,
 * which it has right there?
 *
 * The answer is a ladder. The person's own GitHub user token reaches everything they can; it never
 * leaves the server. Narrowed to the one repository (GitHub's scoped user token) it is theirs to
 * give, while they are linked and GitHub says they can push. Failing that, the App's installation
 * token for the repository pushes as the App. Below that, the App's read-only token, or none, with a
 * note that says why the sandbox can't push.
 *
 * The laws. For every creator (a person or none), link, GitHub's answer about push access, scoping
 * and the App's tokens, the token sbx hands out is never the creator's own user token, and a sandbox
 * with no creator gets at most the App's read-only token (AGENTS.md, Sign-in: "Their unscoped user
 * token never leaves the server"; GitHub.ts: "A pull request's sandbox has no creator: it reads as
 * the App, since anyone may push to it"). The token is the scoped one when the creator is linked,
 * can push and GitHub scopes it, else the App's push token when they can push and the App has one,
 * else the App's read-only token, else none; and exactly the answers that can't push carry a note
 * ("the creator's token scoped to that one repository ... while they are linked and can push to it
 * on GitHub, the App's installation token for it when GitHub won't scope theirs, or the App's
 * read-only token and a note otherwise", AGENTS.md).
 *
 * The model is a pure function from those answers to the token's kind and whether a note comes with
 * it. The driver builds the real `GitHub` over mocked `ServerConfig`, `Auth`, `GitHubRest` and
 * `GitHubApp` whose tokens are distinct strings, and observes which one `sandboxAccess` returned.
 * Histories are lists of independent requests, each with its own answers.
 *
 * Limits: GitHub's name for the person (`sandboxPerson`) is not given here, so `person` is not
 * observed; the caches' lifetimes (ten minutes, or a scoped token's expiry) are not observed, since
 * each request builds its own service. Whether the creator is still a member of the sandbox's
 * organization is not asked here (`Sandbox.githubAccess` doesn't ask it either).
 */
import { GitHubLinkBroken, GitHubNotLinked, type UserId } from "@sbx/contract";
import { Auth } from "@sbx/server/auth/Auth";
import { AuthStore } from "@sbx/server/auth/AuthStore";
import { GitHubError } from "@sbx/server/github/errors";
import { GitAccess } from "@sbx/server/github/gitAccess";
import { GitHubApp } from "@sbx/server/github/GitHubApp";
import { GitHubRest } from "@sbx/server/github/GitHubRest";
import { ServerConfig } from "@sbx/server/ServerConfig";
import { differs, oracleProperty, type Observation, pass } from "@tanstack/oracles";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as fc from "fast-check";

import { endingOf, loadOwned, unusedVerifications, userIdOf } from "./access-fakes.ts";

const TOKENS = {
  user: "the-creators-own-user-token",
  scoped: "the-creators-token-scoped-to-the-repository",
  appPush: "the-apps-push-token",
  appRead: "the-apps-read-only-token",
} as const;
const TOKEN_KINDS = ["user", "scoped", "app push", "app read", "none"] as const;
type TokenKind = (typeof TOKEN_KINDS)[number];

const LINKS = ["linked", "not linked", "link broken"] as const;
type Link = (typeof LINKS)[number];
const PUSH_ANSWERS = [
  "pushes",
  "can't push",
  "no permissions",
  "no such repository",
  "refuses the token",
  "fails",
] as const;
type PushAnswer = (typeof PUSH_ANSWERS)[number];

const generatedAccessRequest = fc.record({
  appConfigured: fc.oneof({ arbitrary: fc.constant(true), weight: 8 }, fc.constant(false)),
  hasCreator: fc.oneof({ arbitrary: fc.constant(true), weight: 4 }, fc.constant(false)),
  link: fc.oneof(
    { arbitrary: fc.constant<Link>("linked"), weight: 4 },
    fc.constantFrom<Link>(...LINKS),
  ),
  pushAnswer: fc.oneof(
    { arbitrary: fc.constant<PushAnswer>("pushes"), weight: 4 },
    fc.constantFrom<PushAnswer>(...PUSH_ANSWERS),
  ),
  hasGitHubId: fc.oneof({ arbitrary: fc.constant(true), weight: 5 }, fc.constant(false)),
  hasInstallation: fc.oneof({ arbitrary: fc.constant(true), weight: 3 }, fc.constant(false)),
  scopes: fc.boolean(),
  /** Whether GitHub gives the App's installation its tokens for the repository. */
  appTokensGiven: fc.oneof({ arbitrary: fc.constant(true), weight: 3 }, fc.constant(false)),
});
type AccessRequest =
  typeof generatedAccessRequest extends fc.Arbitrary<infer Request> ? Request : never;

const accessHistories = fc.array(generatedAccessRequest, { minLength: 1, maxLength: 8 });
type AccessHistory = typeof accessHistories extends fc.Arbitrary<infer History> ? History : never;

type Answer = {
  readonly token: TokenKind;
  readonly note: boolean;
};

/** The App's installation token for the repository: only for one it reaches, while GitHub gives it. */
const appGives = (accessRequest: AccessRequest) =>
  accessRequest.hasGitHubId && accessRequest.hasInstallation && accessRequest.appTokensGiven;

const readOnly = (accessRequest: AccessRequest): Answer => {
  if (appGives(accessRequest)) return { token: "app read", note: true };
  return { token: "none", note: true };
};

/** AGENTS.md, Sign-in, "git and gh in a sandbox": the ladder, top first. */
const answerOf = (accessRequest: AccessRequest): Answer => {
  if (!accessRequest.appConfigured) return { token: "none", note: true };
  if (!accessRequest.hasCreator) return readOnly(accessRequest);
  const canPush = accessRequest.link === "linked" && accessRequest.pushAnswer === "pushes";
  if (!canPush) return readOnly(accessRequest);
  if (accessRequest.hasGitHubId && accessRequest.scopes) {
    return { token: "scoped", note: false };
  }
  if (appGives(accessRequest)) return { token: "app push", note: false };
  return readOnly(accessRequest);
};

const statesOf = (accessHistory: AccessHistory) => {
  const states = new Set<string>();
  for (const accessRequest of accessHistory) {
    const answer = answerOf(accessRequest);
    if (!accessRequest.hasCreator && accessRequest.appConfigured) {
      states.add("a pull request's sandbox");
    }
    if (answer.token === "scoped") states.add("the creator's scoped token");
    if (answer.token === "app push") states.add("GitHub won't scope theirs");
    if (answer.token === "app read" && accessRequest.hasCreator) {
      states.add("the creator can't push");
    }
    if (answer.token === "none" && accessRequest.appConfigured) states.add("no token at all");
  }
  return [...states];
};

type Expected = {
  readonly answers: ReadonlyArray<Answer>;
  readonly states: ReadonlyArray<string>;
};

const model = (accessHistory: AccessHistory): Expected => ({
  answers: accessHistory.map(answerOf),
  states: statesOf(accessHistory),
});

const CREATOR = userIdOf(1);

const githubError = (failure: "unauthorized" | "unavailable") =>
  new GitHubError({ operation: "oracle", failure, retryable: false, message: "GitHub says no." });

type FullRepository = NonNullable<Effect.Success<ReturnType<GitHubRest["Service"]["repository"]>>>;

/**
 * GitHub's repository as `Repos.get` answers, with only what sbx reads given: the rest of its many
 * fields don't decide anything here, and JSON is how GitHub sends it.
 */
const githubRepositoryOf = (pushAnswer: PushAnswer): FullRepository => {
  const repository = {
    id: 7,
    name: "app",
    owner: { login: "acme" },
    private: true,
    default_branch: "main",
    pushed_at: null,
  };
  if (pushAnswer === "no permissions") return JSON.parse(JSON.stringify(repository));
  return JSON.parse(
    JSON.stringify({ ...repository, permissions: { push: pushAnswer === "pushes" } }),
  );
};

const tokenKindOf = (token: Redacted.Redacted | null): TokenKind => {
  if (token === null) return "none";
  const value = Redacted.value(token);
  if (value === TOKENS.user) return "user";
  if (value === TOKENS.scoped) return "scoped";
  if (value === TOKENS.appPush) return "app push";
  if (value === TOKENS.appRead) return "app read";
  return "none";
};

const appAccessOf = (accessRequest: AccessRequest, token: string) => {
  if (!accessRequest.hasGitHubId || !accessRequest.hasInstallation) {
    return GitAccess.Anonymous({ refusal: null });
  }
  if (!accessRequest.appTokensGiven) {
    return GitAccess.Anonymous({ refusal: "GitHub gave sbx's App no token for acme/app." });
  }
  return GitAccess.InstallationToken({ token: Redacted.make(token) });
};

const requestFromProduction = async (accessRequest: AccessRequest) => {
  let githubApp = Option.none<{
    readonly slug: string;
    readonly clientId: string;
    readonly clientSecret: Redacted.Redacted;
    readonly privateKey: Redacted.Redacted;
    readonly webhookSecret: Option.Option<Redacted.Redacted>;
  }>();
  if (accessRequest.appConfigured) {
    githubApp = Option.some({
      slug: "sbx-test",
      clientId: "client",
      clientSecret: Redacted.make("client-secret"),
      privateKey: Redacted.make("private-key"),
      webhookSecret: Option.none(),
    });
  }
  const mocks = Layer.mergeAll(
    Layer.mock(ServerConfig)({
      port: 8080,
      databaseUrl: Redacted.make("postgres://unused"),
      authSecret: Redacted.make("auth-secret"),
      authUrl: new URL("http://sbx.test"),
      authTrustedOrigins: [],
      apiUrl: new URL("http://sbx.test"),
      previewUrl: new URL("http://sbx.test"),
      githubApp,
      controllersKey: Redacted.make("controllers-key"),
      signUpAllowlist: [],
    }),
    Layer.mock(Auth)({
      verifications: unusedVerifications,
      githubTokenFor: () => {
        if (accessRequest.link === "not linked") {
          return Effect.fail(new GitHubNotLinked({ message: "Not linked." }));
        }
        if (accessRequest.link === "link broken") {
          return Effect.fail(new GitHubLinkBroken({ message: "Link again." }));
        }
        return Effect.succeed(Redacted.make(TOKENS.user));
      },
    }),
    Layer.mock(AuthStore)({}),
    Layer.mock(GitHubRest)({
      repository: () => {
        if (accessRequest.pushAnswer === "refuses the token") {
          return Effect.fail(githubError("unauthorized"));
        }
        if (accessRequest.pushAnswer === "fails") {
          return Effect.fail(githubError("unavailable"));
        }
        if (accessRequest.pushAnswer === "no such repository") return Effect.succeed(null);
        return Effect.succeed(githubRepositoryOf(accessRequest.pushAnswer));
      },
      scopeUserToken: () => {
        if (!accessRequest.scopes) return Effect.fail(githubError("unavailable"));
        return Effect.succeed({ token: Redacted.make(TOKENS.scoped), expiresAt: null });
      },
      authenticatedUser: () => Effect.fail(githubError("unavailable")),
    }),
    Layer.mock(GitHubApp)({
      gitAccess: () => Effect.succeed(appAccessOf(accessRequest, TOKENS.appRead)),
      sandboxAccess: () => Effect.succeed(appAccessOf(accessRequest, TOKENS.appPush)),
    }),
  );
  const githubModule = await loadOwned(() => import("@sbx/server/github/GitHub"));
  if ("crashed" in githubModule) return githubModule;
  const { GitHub } = githubModule;
  let creator: UserId | null = null;
  if (accessRequest.hasCreator) creator = CREATOR;
  let githubId: number | null = null;
  if (accessRequest.hasGitHubId) githubId = 7;
  let githubInstallationId: number | null = null;
  if (accessRequest.hasInstallation) githubInstallationId = 3;
  const ending = await endingOf(
    GitHub.use((github) =>
      github.sandboxAccess(creator, { owner: "acme", name: "app", githubId, githubInstallationId }),
    ),
    GitHub.layerNoDeps.pipe(Layer.provide(mocks)),
  );
  if (ending.kind === "died") return { crashed: ending.defect };
  if (ending.kind === "failed") return { failed: ending.tag };
  return { token: tokenKindOf(ending.value.token), note: (ending.value.note ?? "") !== "" };
};

const driver = async (
  accessHistory: AccessHistory,
  observe: (checkpoint: string, value: Awaited<ReturnType<typeof requestFromProduction>>) => void,
) => {
  // Each request gets services of its own, so no cache carries one's answer to the next.
  const answers = await Promise.all(accessHistory.map(requestFromProduction));
  for (const [index, answer] of answers.entries()) observe(`request ${index}`, answer);
};

const AnswerSeen = Schema.Struct({ token: Schema.Literals(TOKEN_KINDS), note: Schema.Boolean });

const compareAnswers = (
  law: string,
  accessHistory: AccessHistory,
  observations: ReadonlyArray<Observation>,
  expected: Expected,
  project: (answer: Answer, accessRequest: AccessRequest) => object,
) => {
  for (const [index, accessRequest] of accessHistory.entries()) {
    const owed = expected.answers[index];
    const seen = observations.find(
      (observation) => observation.checkpoint === `request ${index}`,
    )?.value;
    let seenView: object = { notAnAnswer: seen ?? null };
    if (Schema.is(AnswerSeen)(seen)) seenView = project(seen, accessRequest);
    let owedView: object = { notAnAnswer: null };
    if (owed !== undefined) owedView = project(owed, accessRequest);
    const difference = differs(`request ${index}`, law, seenView, owedView);
    if (difference !== undefined) return difference;
  }
  return pass;
};

/** The no-leak law's view: whether the token is the person's own, or pushes for a creatorless one. */
const leakView = (answer: Answer, accessRequest: AccessRequest) => ({
  personsOwnToken: answer.token === "user",
  pushesWithoutCreator:
    !accessRequest.hasCreator && (answer.token === "scoped" || answer.token === "app push"),
});

const request = (overrides: Partial<AccessRequest>): AccessRequest => ({
  appConfigured: true,
  hasCreator: true,
  link: "linked",
  pushAnswer: "pushes",
  hasGitHubId: true,
  hasInstallation: true,
  scopes: true,
  appTokensGiven: true,
  ...overrides,
});

const constructed = [
  {
    name: "the ladder, rung by rung",
    enters: [
      "the creator's scoped token",
      "GitHub won't scope theirs",
      "the creator can't push",
      "no token at all",
    ],
    build: (): AccessHistory => [
      request({}),
      request({ scopes: false }),
      request({ scopes: false, appTokensGiven: false }),
      request({ pushAnswer: "can't push" }),
      request({ link: "not linked" }),
      request({ hasInstallation: false, scopes: false }),
    ],
  },
  {
    name: "GitHub's answers about push access",
    enters: ["the creator can't push"],
    build: (): AccessHistory =>
      PUSH_ANSWERS.map((pushAnswer) => request({ pushAnswer, hasGitHubId: true })),
  },
  {
    name: "a pull request's sandbox",
    enters: ["a pull request's sandbox"],
    build: (): AccessHistory => [
      request({ hasCreator: false }),
      request({ hasCreator: false, appTokensGiven: false }),
      request({ hasCreator: false, link: "link broken" }),
    ],
  },
  {
    name: "no GitHub App, and no GitHub id",
    enters: ["no token at all"],
    build: (): AccessHistory => [
      request({ appConfigured: false }),
      request({ hasGitHubId: false }),
      request({ hasGitHubId: false, hasInstallation: false }),
    ],
  },
];

const histories = {
  arbitrary: accessHistories,
  states: [
    "the creator's scoped token",
    "GitHub won't scope theirs",
    "the creator can't push",
    "a pull request's sandbox",
    "no token at all",
  ],
  runs: 60,
  fixedSeeds: [1],
  constructed,
  bases: 2,
};

const replaceFirstToken = (trace: ReadonlyArray<Observation>, tokenKind: TokenKind) =>
  trace.map((observation, index) => {
    if (index !== 0 || !Schema.is(AnswerSeen)(observation.value)) return observation;
    return { ...observation, value: { ...observation.value, token: tokenKind } };
  });

oracleProperty({
  id: "access/sandbox-token-never-leaks",
  owns: ["apps/server/src/github/GitHub.ts"],
  law: {
    statement:
      "For every creator (a person or none), link, GitHub answer about push access, scoping and App tokens, the token a sandbox gets is never its creator's own GitHub user token, and a sandbox with no creator gets at most the App's read-only token.",
    authority:
      "AGENTS.md, Sign-in, 'git and gh in a sandbox' ('Their unscoped user token never leaves the server: any member can change the recipe that runs in a sandbox, so whatever the VM holds is theirs to read'); GitHub.ts, sandboxAccess's doc comment ('A pull request's sandbox has no creator: it reads as the App, since anyone may push to it').",
    limits:
      "Whether the creator is still a member of the sandbox's organization is not asked by sandboxAccess or its caller, so it is not part of this law.",
  },
  histories,
  model,
  reached: (_accessHistory, _trace, expected) => expected.states,
  driver,
  check: (accessHistory, observations, expected) =>
    compareAnswers("never leaks", accessHistory, observations, expected, leakView),
  calibrations: [
    {
      name: "the creator's own token handed out",
      law: "never leaks",
      history: { constructed: "the ladder, rung by rung" },
      corrupt: (trace) => replaceFirstToken(trace, "user"),
    },
  ],
});

oracleProperty({
  id: "access/sandbox-token-ladder",
  owns: ["apps/server/src/github/GitHub.ts"],
  law: {
    statement:
      "For every request, the token is the creator's scoped to the one repository when they are linked, GitHub says they can push and GitHub scopes it; else the App's push token when they can push and the App has one; else the App's read-only token; else none; and exactly the answers that can't push carry a note saying why.",
    authority:
      "AGENTS.md, Sign-in ('GitHub.sandboxAccess answers with the creator's token scoped to that one repository ... while they are linked and can push to it on GitHub, the App's installation token for it when GitHub won't scope theirs, or the App's read-only token and a note otherwise'); GitHub.ts, pushAccesses' doc comment ('Their sandbox pushes only while they can, with their token narrowed to it, or the App's when GitHub won't narrow theirs').",
    limits:
      "The note's wording is not observed, only that a non-empty one comes with every answer that can't push and none with one that can.",
  },
  histories,
  model,
  reached: (_accessHistory, _trace, expected) => expected.states,
  driver,
  check: (accessHistory, observations, expected) =>
    compareAnswers("ladder", accessHistory, observations, expected, (answer) => answer),
  calibrations: [
    {
      name: "the App's push token where the scoped one is owed",
      law: "ladder",
      history: { constructed: "the ladder, rung by rung" },
      corrupt: (trace) => replaceFirstToken(trace, "app push"),
    },
  ],
});
