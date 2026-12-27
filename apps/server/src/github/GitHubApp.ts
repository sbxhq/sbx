import { fullNameOf } from "@sbx/contract";
import * as App from "@distilled.cloud/github/App";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { ServerConfig } from "../ServerConfig.ts";
import type { GitHubError } from "./errors.ts";
import {
  GitAccess,
  type RepositoryAccess,
  repositoryAccessOf,
  type RepositoryOnGitHub,
} from "./gitAccess.ts";
import { GitHubRest } from "./GitHubRest.ts";
import type { DeploymentState, InstallationPermissions } from "./fields.ts";
import { makeSettledCache } from "../cache/settledCache.ts";

/** GitHub's installation tokens last an hour; a cached one is used until ten minutes before. */
const INSTALLATION_TOKEN_TTL = Duration.minutes(50);
const INSTALLATION_TOKEN_CAPACITY = 1000;

/**
 * What an installation token is for: git reading the repository; git and gh in a person's sandbox,
 * which push and open pull requests there and nowhere else, and read CI's runs, checks and statuses
 * but can't change workflows or run them, since whoever can change its recipe can read it; or a
 * pull request's comment and deployment.
 */
type TokenPurpose = "contents" | "sandbox" | "pull-requests";

const SANDBOX_WRITES: InstallationPermissions = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
};

const PERMISSIONS: Record<TokenPurpose, InstallationPermissions> = {
  contents: { contents: "read" },
  sandbox: { ...SANDBOX_WRITES, actions: "read", checks: "read", statuses: "read" },
  "pull-requests": { pull_requests: "write", deployments: "write" },
};

class InstallationTokenKey extends Data.Class<{
  readonly installationId: number;
  readonly githubRepositoryId: number;
  readonly purpose: TokenPurpose;
}> {}

/** Marks sbx's one comment on a pull request, so it is edited in place rather than added again. */
const PULL_REQUEST_COMMENT_MARKER = "<!-- sbx: pull request sandbox -->";

/** Each pull request its own, so one's newest deployment never marks another's inactive. */
const environmentOf = (pullRequestNumber: number) => `sbx pull request #${pullRequestNumber}`;

const tokenKeyOf = (repositoryOnGitHub: RepositoryOnGitHub, tokenPurpose: TokenPurpose) => {
  const { githubId, githubInstallationId } = repositoryOnGitHub;
  if (githubId === null || githubInstallationId === null) return null;
  return new InstallationTokenKey({
    installationId: githubInstallationId,
    githubRepositoryId: githubId,
    purpose: tokenPurpose,
  });
};

const refusedAccess = (repositoryOnGitHub: RepositoryOnGitHub, gitHubError: GitHubError) =>
  GitAccess.Anonymous({
    refusal: `GitHub gave sbx's App no token for ${fullNameOf(repositoryOnGitHub)} (${gitHubError.message}), so git reads it anonymously, which only a public repository allows. Add the repository again through an installation that reaches it.`,
  });

/**
 * sbx's GitHub App acting as itself: installation tokens for git to read a repository and for a
 * sandbox to push to it, and a pull request sandbox's comment and deployment.
 */
export class GitHubApp extends Context.Service<GitHubApp>()("@sbx/server/github/GitHubApp", {
  make: Effect.gen(function* () {
    const config = yield* ServerConfig;
    const githubRest = yield* GitHubRest;

    // Signed once at start, so a key that isn't one stops the server instead of every build.
    let signingApp: {
      readonly appId: string;
      readonly privateKey: Redacted.Redacted;
      /** The login GitHub shows on what the App writes. */
      readonly botLogin: string;
    } | null = null;
    if (Option.isSome(config.githubApp)) {
      const pem = yield* Effect.fromResult(
        Base64.decodeString(Redacted.value(config.githubApp.value.privateKey)),
      ).pipe(Effect.orDie);
      const appSigning = { appId: config.githubApp.value.clientId, privateKey: Redacted.make(pem) };
      yield* App.appJwt(appSigning).pipe(
        Effect.mapError(
          (error) =>
            new Error(`SBX_GITHUB_PRIVATE_KEY is not the App's private key: ${error.message}`),
        ),
        Effect.orDie,
      );
      signingApp = { ...appSigning, botLogin: `${config.githubApp.value.slug}[bot]` };
    }

    /** The App's own token: a JWT, signed for each call. */
    const appJwt = Effect.fnUntraced(function* () {
      if (signingApp === null) return yield* Effect.die(new Error("This sbx has no GitHub App."));
      return yield* App.appJwt(signingApp).pipe(Effect.orDie);
    });

    const mintToken = Effect.fnUntraced(function* (installationTokenKey: InstallationTokenKey) {
      const { installationId, githubRepositoryId, purpose } = installationTokenKey;
      const createAccessToken = (installationPermissions: InstallationPermissions) =>
        Effect.flatMap(appJwt(), (token) =>
          githubRest.createAccessToken(
            token,
            installationId,
            githubRepositoryId,
            installationPermissions,
          ),
        );
      const token = createAccessToken(PERMISSIONS[purpose]);
      if (purpose !== "sandbox") return yield* token;
      // An installation that hasn't accepted the App's CI permissions yet is refused them (422).
      return yield* token.pipe(
        Effect.catchIf(
          (error) => error.failure === "rejected",
          () => createAccessToken(SANDBOX_WRITES),
        ),
      );
    });

    const installationTokens = yield* makeSettledCache(mintToken, {
      capacity: INSTALLATION_TOKEN_CAPACITY,
      timeToLive: (exit) => {
        if (Exit.isSuccess(exit)) return INSTALLATION_TOKEN_TTL;
        return Duration.zero;
      },
    });

    /** With a cached installation token where the App reaches the repository. */
    const gitAccess = Effect.fn("GitHubApp.gitAccess")(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
    ) {
      const tokenKey = tokenKeyOf(repositoryOnGitHub, "contents");
      if (signingApp === null || tokenKey === null) return GitAccess.Anonymous({ refusal: null });
      return yield* installationTokens.get(tokenKey).pipe(
        Effect.map((token) => GitAccess.InstallationToken({ token })),
        Effect.catchTag("GitHubError", (error) =>
          Effect.succeed(refusedAccess(repositoryOnGitHub, error)),
        ),
      );
    });

    /** A token for one build alone, which providers may keep with its steps: revoked after. */
    const mintBuildAccess = Effect.fnUntraced(function* (repositoryOnGitHub: RepositoryOnGitHub) {
      const tokenKey = tokenKeyOf(repositoryOnGitHub, "contents");
      if (signingApp === null || tokenKey === null) return GitAccess.Anonymous({ refusal: null });
      return yield* mintToken(tokenKey).pipe(
        Effect.map((token) => GitAccess.InstallationToken({ token })),
        Effect.catchTag("GitHubError", (error) =>
          Effect.succeed(refusedAccess(repositoryOnGitHub, error)),
        ),
      );
    });

    const revokeBuildAccess = (buildGitAccess: GitAccess) => {
      if (GitAccess.$is("Anonymous")(buildGitAccess)) return Effect.void;
      return githubRest.revokeAccessToken(buildGitAccess.token).pipe(Effect.ignore);
    };

    const withBuildAccess = <A, E, R>(
      repositoryOnGitHub: RepositoryOnGitHub,
      use: (buildRepositoryAccess: RepositoryAccess) => Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        mintBuildAccess(repositoryOnGitHub),
        (buildGitAccess) => use(repositoryAccessOf(repositoryOnGitHub, buildGitAccess)),
        revokeBuildAccess,
      );

    /** A cached token that pushes to the repository alone, or none where the App doesn't reach it. */
    const sandboxAccess = Effect.fn("GitHubApp.sandboxAccess")(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
    ) {
      const tokenKey = tokenKeyOf(repositoryOnGitHub, "sandbox");
      if (signingApp === null || tokenKey === null) return GitAccess.Anonymous({ refusal: null });
      return yield* installationTokens.get(tokenKey).pipe(
        Effect.map((token) => GitAccess.InstallationToken({ token })),
        Effect.catchTag("GitHubError", (error) =>
          Effect.succeed(refusedAccess(repositoryOnGitHub, error)),
        ),
      );
    });

    /** The installation's token where the repository has one; none reads public ones only. */
    const readTokenFor = Effect.fnUntraced(function* (repositoryOnGitHub: RepositoryOnGitHub) {
      const repositoryGitAccess = yield* gitAccess(repositoryOnGitHub);
      if (GitAccess.$is("InstallationToken")(repositoryGitAccess)) return repositoryGitAccess.token;
      return null;
    });

    const branchHead = Effect.fn("GitHubApp.branchHead")(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
      branch: string,
    ) {
      return yield* githubRest.branchHead(
        repositoryOnGitHub.owner,
        repositoryOnGitHub.name,
        branch,
        yield* readTokenFor(repositoryOnGitHub),
      );
    });

    const branches = Effect.fn("GitHubApp.branches")(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
      limit: number,
    ) {
      return yield* githubRest.branches(
        repositoryOnGitHub.owner,
        repositoryOnGitHub.name,
        yield* readTokenFor(repositoryOnGitHub),
        limit,
      );
    });

    const pusherOf = Effect.fn("GitHubApp.pusherOf")(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
      branch: string,
      commit: string,
    ) {
      return yield* githubRest.pusherOf(
        repositoryOnGitHub.owner,
        repositoryOnGitHub.name,
        branch,
        commit,
        yield* readTokenFor(repositoryOnGitHub),
      );
    });

    const installation = Effect.fn("GitHubApp.installation")(function* (installationId: number) {
      return yield* githubRest.appInstallation(yield* appJwt(), installationId);
    });

    const repositoryInstallation = Effect.fn("GitHubApp.repositoryInstallation")(function* (
      owner: string,
      name: string,
    ) {
      return yield* githubRest.repositoryInstallation(yield* appJwt(), owner, name);
    });

    /** Every repository the installation reaches, read with a token for their names alone. */
    const reachedRepositories = Effect.fn("GitHubApp.reachedRepositories")(function* (
      installationId: number,
    ) {
      const token = yield* githubRest.createMetadataToken(yield* appJwt(), installationId);
      return yield* githubRest
        .accessibleRepositories(token)
        .pipe(Effect.ensuring(githubRest.revokeAccessToken(token).pipe(Effect.ignore)));
    });

    /** None where the App doesn't reach the repository, which then gets no comment or deployment. */
    const pullRequestTokenFor = Effect.fnUntraced(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
    ) {
      const tokenKey = tokenKeyOf(repositoryOnGitHub, "pull-requests");
      if (signingApp === null || tokenKey === null) return null;
      return yield* installationTokens.get(tokenKey);
    });

    /** None where the App doesn't reach the repository. */
    const openPullRequests = Effect.fn("GitHubApp.openPullRequests")(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
    ) {
      const token = yield* pullRequestTokenFor(repositoryOnGitHub);
      if (token === null) return null;
      return yield* githubRest.openPullRequests(
        repositoryOnGitHub.owner,
        repositoryOnGitHub.name,
        token,
      );
    });

    /** sbx's one comment on the pull request: the App's marked comment edited, or a new one. */
    const writePullRequestComment = Effect.fn("GitHubApp.writePullRequestComment")(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
      pullRequestNumber: number,
      body: string,
    ) {
      const token = yield* pullRequestTokenFor(repositoryOnGitHub);
      if (token === null || signingApp === null) return;
      const { owner, name } = repositoryOnGitHub;
      const markedBody = `${PULL_REQUEST_COMMENT_MARKER}\n${body}`;
      const { botLogin } = signingApp;
      const comments = yield* githubRest.issueComments(owner, name, pullRequestNumber, token);
      // Only the App's own: anyone can paste the marker, and the App can't edit their comment.
      const ownComment = comments.find(
        (comment) =>
          comment.user?.login === botLogin &&
          comment.body?.includes(PULL_REQUEST_COMMENT_MARKER) === true,
      );
      if (ownComment === undefined) {
        yield* githubRest.createIssueComment(owner, name, pullRequestNumber, token, markedBody);
        return;
      }
      yield* githubRest.updateIssueComment(owner, name, ownComment.id, token, markedBody);
    });

    /**
     * The head's deployment to the pull request's environment, made the first time, and its status
     * now; an `inactive` one is only reported for a deployment that exists.
     */
    const reportDeployment = Effect.fn("GitHubApp.reportDeployment")(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
      deploymentReport: {
        readonly pullRequestNumber: number;
        readonly head: string;
        readonly state: DeploymentState;
        readonly description: string;
        readonly environmentUrl: string | null;
      },
    ) {
      const token = yield* pullRequestTokenFor(repositoryOnGitHub);
      if (token === null) return;
      const { owner, name } = repositoryOnGitHub;
      const { pullRequestNumber, head, state, description, environmentUrl } = deploymentReport;
      const environment = environmentOf(pullRequestNumber);
      const [headDeployment] = yield* githubRest.deployments(owner, name, token, head, environment);
      let deploymentId = headDeployment?.id;
      if (deploymentId === undefined) {
        if (state === "inactive") return;
        const createdDeployment = yield* githubRest.createDeployment(owner, name, token, {
          sha: head,
          environment,
          description: `The sandbox of pull request #${pullRequestNumber}`,
        });
        deploymentId = createdDeployment.id;
      }
      yield* githubRest.createDeploymentStatus(owner, name, token, deploymentId, {
        state,
        description,
        environmentUrl,
      });
    });

    return {
      gitAccess,
      withBuildAccess,
      sandboxAccess,
      branchHead,
      branches,
      pusherOf,
      installation,
      repositoryInstallation,
      reachedRepositories,
      openPullRequests,
      writePullRequestComment,
      reportDeployment,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(GitHubRest.layer),
    Layer.provide(ServerConfig.layer),
  );
}
