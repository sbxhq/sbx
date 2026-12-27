import * as GitHubSdk from "@distilled.cloud/github";
import * as Apps from "@distilled.cloud/github/apps";
import * as Issues from "@distilled.cloud/github/issues";
import * as Pulls from "@distilled.cloud/github/pulls";
import * as Repos from "@distilled.cloud/github/repos";
import * as Search from "@distilled.cloud/github/search";
import * as Users from "@distilled.cloud/github/users";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { externalCalls, makeCircuitBreaker } from "../external/calls.ts";
import { GitHubError } from "./errors.ts";
import {
  type DeploymentState,
  type InstallationPermissions,
  PullRequest,
  type UserPermissions,
} from "./fields.ts";

/** A hundred to a page: a person's installations and their repositories, up to a thousand each. */
const MAX_PAGES = 10;

const actingWith = (token: Redacted.Redacted) =>
  Effect.provideService(
    GitHubSdk.Credentials,
    Effect.succeed({ token, apiBaseUrl: GitHubSdk.DEFAULT_API_BASE_URL, userAgent: "sbx" }),
  );

/**
 * Without a token GitHub answers for public repositories only, sixty times an hour per address.
 * The SDK always writes a bearer header, so an empty one is dropped before the request leaves.
 */
const actingAnonymously = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  call.pipe(
    Effect.updateService(
      HttpClient.HttpClient,
      HttpClient.mapRequest(HttpClientRequest.removeHeader("authorization")),
    ),
    actingWith(Redacted.make("")),
  );

const actingWithOptional = (token: Redacted.Redacted | null) => {
  if (token === null) return actingAnonymously;
  return actingWith(token);
};

/** Every page of a listing, until GitHub's count or `MAX_PAGES`. */
const allPages = Effect.fnUntraced(function* <A, E, R>(
  pageOf: (
    page: number,
  ) => Effect.Effect<{ readonly totalCount: number; readonly onPage: ReadonlyArray<A> }, E, R>,
) {
  const listed: Array<A> = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { totalCount, onPage } = yield* pageOf(page);
    listed.push(...onPage);
    if (onPage.length === 0 || listed.length >= totalCount) break;
  }
  return listed;
});

const DEPLOYMENT_DESCRIPTION_CHARACTERS = 140;

/** A deployment's "View deployment" link, when it has one. */
const environmentUrlOf = (environmentUrl: string | null) => {
  if (environmentUrl === null) return {};
  return { environment_url: environmentUrl };
};

/** GitHub's largest page, for branches, pull requests and comments. */
const PER_PAGE = 100;

/** The SDK types a pull request's `state` as any string; sbx reads `open` or `closed`. */
const decodePullRequests = (listed: ReadonlyArray<Pulls.PullRequestSimple>) =>
  Schema.decodeUnknownEffect(Schema.Array(PullRequest))(listed).pipe(Effect.orDie);

/** GitHub's REST API, as sbx calls it: every call with a deadline and through GitHub's circuit. */
export class GitHubRest extends Context.Service<GitHubRest>()("@sbx/server/github/GitHubRest", {
  make: Effect.gen(function* () {
    const asGitHubCall = externalCalls({
      name: "GitHub",
      context: Context.make(HttpClient.HttpClient, yield* HttpClient.HttpClient),
      callGuards: {
        circuitBreaker: yield* makeCircuitBreaker("GitHub"),
        circuitKey: "github",
        // A refused token is one person's or one installation's, never sbx's own key.
        whenUnauthorized: Effect.void,
      },
      failWith: (details) => new GitHubError(details),
      isOwnError: Schema.is(GitHubError),
    });

    const authenticatedUser = (token: Redacted.Redacted) =>
      Users.getAuthenticated({}).pipe(actingWith(token), asGitHubCall("authenticatedUser"));

    // Needs the App's `email_addresses` permission: a GitHub App's token has no OAuth scopes.
    const emailAddresses = (token: Redacted.Redacted) =>
      Users.listEmailsForAuthenticatedUser({ per_page: 100 }).pipe(
        actingWith(token),
        asGitHubCall("emailAddresses"),
      );

    const installations = (token: Redacted.Redacted) =>
      allPages((page) =>
        Apps.listInstallationsForAuthenticatedUser({ per_page: 100, page }).pipe(
          Effect.map((listedInstallations) => ({
            totalCount: listedInstallations.total_count,
            onPage: listedInstallations.installations,
          })),
          actingWith(token),
          asGitHubCall("installations"),
        ),
      );

    const installationRepositories = (token: Redacted.Redacted, installationId: number) =>
      allPages((page) =>
        Apps.listInstallationReposForAuthenticatedUser({
          installation_id: installationId,
          per_page: 100,
          page,
        }).pipe(
          Effect.map((listedRepositories) => ({
            totalCount: listedRepositories.total_count,
            onPage: listedRepositories.repositories,
          })),
          actingWith(token),
          asGitHubCall("installationRepositories"),
        ),
      );

    /** Null when GitHub has no such repository the token can see. */
    const repository = (owner: string, name: string, token: Redacted.Redacted | null) =>
      Repos.get({ owner, repo: name }).pipe(
        Effect.asSome,
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        actingWithOptional(token),
        asGitHubCall("repository"),
        Effect.map(Option.getOrNull),
      );

    /** The branch's newest commit; null when GitHub has no such branch the token can see. */
    const branchHead = (
      owner: string,
      name: string,
      branch: string,
      token: Redacted.Redacted | null,
    ) =>
      Repos.getBranch({ owner, repo: name, branch }).pipe(
        Effect.map(({ commit }) => Option.some(commit.sha)),
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        actingWithOptional(token),
        asGitHubCall("branch"),
        Effect.map(Option.getOrNull),
      );

    /** Up to `limit` branch names, by name, a page of a hundred at a time. */
    const branches = Effect.fnUntraced(function* (
      owner: string,
      name: string,
      token: Redacted.Redacted | null,
      limit: number,
    ) {
      const branchNames: Array<string> = [];
      for (let page = 1; branchNames.length < limit; page += 1) {
        const githubBranches = yield* Repos.listBranches({
          owner,
          repo: name,
          per_page: PER_PAGE,
          page,
        }).pipe(actingWithOptional(token), asGitHubCall("branches"));
        branchNames.push(...githubBranches.map((githubBranch) => githubBranch.name));
        if (githubBranches.length < PER_PAGE) break;
      }
      return branchNames.slice(0, limit);
    });

    /**
     * The GitHub user who last pushed `commit` to the branch, from the repository's activity, newest
     * first; none when the last hundred pushes don't name it.
     */
    const pusherOf = (
      owner: string,
      name: string,
      branch: string,
      commit: string,
      token: Redacted.Redacted | null,
    ) =>
      Repos.listActivities({
        owner,
        repo: name,
        ref: `refs/heads/${branch}`,
        per_page: PER_PAGE,
      }).pipe(
        Effect.map(
          (activities) =>
            activities.find((activity) => activity.after === commit)?.actor?.id ?? null,
        ),
        actingWithOptional(token),
        asGitHubCall("pusherOf"),
      );

    const searchRepositories = (token: Redacted.Redacted, query: string) =>
      Search.repos({ q: query, per_page: 10 }).pipe(
        Effect.map(({ items: repositories }) => repositories),
        actingWith(token),
        asGitHubCall("searchRepositories"),
      );

    /** A token for one repository, as the installation, for an hour. */
    const createAccessToken = (
      appJwt: Redacted.Redacted,
      installationId: number,
      githubRepositoryId: number,
      installationPermissions: InstallationPermissions,
    ) =>
      Apps.createInstallationAccessToken({
        installation_id: installationId,
        repository_ids: [githubRepositoryId],
        permissions: installationPermissions,
      }).pipe(
        Effect.map(({ token }) => token),
        actingWith(appJwt),
        asGitHubCall("createAccessToken"),
      );

    /**
     * The person's token narrowed to one repository and the permissions given, as a new token of
     * theirs. GitHub authenticates this call with the App's client id and secret, never a bearer.
     */
    const scopeUserToken = (
      githubApp: { readonly clientId: string; readonly clientSecret: Redacted.Redacted },
      userToken: Redacted.Redacted,
      owner: string,
      githubRepositoryId: number,
      userPermissions: UserPermissions,
    ) =>
      Apps.scopeToken({
        client_id: githubApp.clientId,
        access_token: userToken,
        target: owner,
        repository_ids: [githubRepositoryId],
        permissions: userPermissions,
      }).pipe(
        Effect.map(({ token, expires_at }) => {
          if (expires_at === null) return { token, expiresAt: null };
          return { token, expiresAt: new Date(expires_at) };
        }),
        actingWith(userToken),
        Effect.updateService(
          HttpClient.HttpClient,
          HttpClient.mapRequest(
            HttpClientRequest.basicAuth(githubApp.clientId, githubApp.clientSecret),
          ),
        ),
        asGitHubCall("scopeUserToken"),
      );

    /** Null when the App has no such installation (uninstalled). */
    const appInstallation = (appJwt: Redacted.Redacted, installationId: number) =>
      Apps.getInstallation({ installation_id: installationId }).pipe(
        Effect.asSome,
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        actingWith(appJwt),
        asGitHubCall("appInstallation"),
        Effect.map(Option.getOrNull),
      );

    /** The App's installation that reaches the repository; null when none does. */
    const repositoryInstallation = (appJwt: Redacted.Redacted, owner: string, name: string) =>
      Apps.getRepoInstallation({ owner, repo: name }).pipe(
        Effect.asSome,
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        actingWith(appJwt),
        asGitHubCall("repositoryInstallation"),
        Effect.map(Option.getOrNull),
      );

    /** A token that reads only what the installation reaches and their names, for an hour. */
    const createMetadataToken = (appJwt: Redacted.Redacted, installationId: number) =>
      Apps.createInstallationAccessToken({
        installation_id: installationId,
        permissions: { metadata: "read" },
      }).pipe(
        Effect.map(({ token }) => token),
        actingWith(appJwt),
        asGitHubCall("createAccessToken"),
      );

    /** `complete` is false when the installation reaches more than sbx reads (`MAX_PAGES`). */
    const accessibleRepositories = (installationToken: Redacted.Redacted) => {
      let githubCount = 0;
      return allPages((page) =>
        Apps.listReposAccessibleToInstallation({ per_page: 100, page }).pipe(
          Effect.map((listedRepositories) => {
            githubCount = listedRepositories.total_count;
            return {
              totalCount: listedRepositories.total_count,
              onPage: listedRepositories.repositories,
            };
          }),
          actingWith(installationToken),
          asGitHubCall("accessibleRepositories"),
        ),
      ).pipe(
        Effect.map((listed) => ({
          githubRepositories: listed,
          complete: listed.length >= githubCount,
        })),
      );
    };

    const revokeAccessToken = (installationToken: Redacted.Redacted) =>
      Apps.revokeInstallationAccessToken({}).pipe(
        actingWith(installationToken),
        asGitHubCall("revokeAccessToken"),
      );

    /** `complete` is false when there are more than `MAX_PAGES` pages of them. */
    const openPullRequests = Effect.fnUntraced(function* (
      owner: string,
      name: string,
      token: Redacted.Redacted,
    ) {
      const pullRequests: Array<PullRequest> = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const onPage = yield* Pulls.list({
          owner,
          repo: name,
          state: "open",
          per_page: PER_PAGE,
          page,
        }).pipe(
          Effect.flatMap(decodePullRequests),
          actingWith(token),
          asGitHubCall("openPullRequests"),
        );
        pullRequests.push(...onPage);
        if (onPage.length < PER_PAGE) return { pullRequests, complete: true };
      }
      return { pullRequests, complete: false };
    });

    // A pull request's conversation is its issue's.
    const issueComments = Effect.fnUntraced(function* (
      owner: string,
      name: string,
      pullRequestNumber: number,
      token: Redacted.Redacted,
    ) {
      const comments: Array<Issues.IssueComment> = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const onPage = yield* Issues.listComments({
          owner,
          repo: name,
          issue_number: pullRequestNumber,
          per_page: PER_PAGE,
          page,
        }).pipe(actingWith(token), asGitHubCall("issueComments"));
        comments.push(...onPage);
        if (onPage.length < PER_PAGE) break;
      }
      return comments;
    });

    const createIssueComment = (
      owner: string,
      name: string,
      pullRequestNumber: number,
      token: Redacted.Redacted,
      body: string,
    ) =>
      Issues.createComment({ owner, repo: name, issue_number: pullRequestNumber, body }).pipe(
        actingWith(token),
        asGitHubCall("createIssueComment"),
      );

    const updateIssueComment = (
      owner: string,
      name: string,
      commentId: number,
      token: Redacted.Redacted,
      body: string,
    ) =>
      Issues.updateComment({ owner, repo: name, comment_id: commentId, body }).pipe(
        actingWith(token),
        asGitHubCall("updateIssueComment"),
      );

    /** The deployments of `sha` to `environment`, newest first. */
    const deployments = (
      owner: string,
      name: string,
      token: Redacted.Redacted,
      sha: string,
      environment: string,
    ) =>
      Repos.listDeployments({ owner, repo: name, sha, environment }).pipe(
        actingWith(token),
        asGitHubCall("deployments"),
      );

    /** A preview's deployment: never merges the base in, needs no checks, and isn't production. */
    const createDeployment = (
      owner: string,
      name: string,
      token: Redacted.Redacted,
      deployment: {
        readonly sha: string;
        readonly environment: string;
        readonly description: string;
      },
    ) =>
      Repos.createDeployment({
        owner,
        repo: name,
        ref: deployment.sha,
        environment: deployment.environment,
        description: deployment.description,
        auto_merge: false,
        required_contexts: [],
        transient_environment: true,
        production_environment: false,
      }).pipe(actingWith(token), asGitHubCall("createDeployment"));

    const createDeploymentStatus = (
      owner: string,
      name: string,
      token: Redacted.Redacted,
      deploymentId: number,
      deploymentStatus: {
        readonly state: DeploymentState;
        readonly description: string;
        readonly environmentUrl: string | null;
      },
    ) =>
      Repos.createDeploymentStatus({
        owner,
        repo: name,
        deployment_id: deploymentId,
        state: deploymentStatus.state,
        // GitHub refuses a longer one.
        description: deploymentStatus.description.slice(0, DEPLOYMENT_DESCRIPTION_CHARACTERS),
        ...environmentUrlOf(deploymentStatus.environmentUrl),
      }).pipe(actingWith(token), asGitHubCall("createDeploymentStatus"));

    return {
      scopeUserToken,
      authenticatedUser,
      emailAddresses,
      installations,
      installationRepositories,
      repository,
      branchHead,
      branches,
      pusherOf,
      searchRepositories,
      createAccessToken,
      appInstallation,
      repositoryInstallation,
      createMetadataToken,
      accessibleRepositories,
      revokeAccessToken,
      openPullRequests,
      issueComments,
      createIssueComment,
      updateIssueComment,
      deployments,
      createDeployment,
      createDeploymentStatus,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(CircuitBreaker.layerStoreMemory()),
  );
}
