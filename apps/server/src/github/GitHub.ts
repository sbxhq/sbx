import {
  GitHubAppNotInstalled,
  GitHubLinkBroken,
  GitHubNotLinked,
  type GitHubRepositoryMatch,
  GitHubRepositoryNotFound,
  type OrganizationId,
  PushAccessRequired,
  type SandboxGitHubAccess,
  type UserId,
  fullNameOf,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { Auth } from "../auth/Auth.ts";
import { AuthStore } from "../auth/AuthStore.ts";
import { ServerConfig } from "../ServerConfig.ts";
import type { GitHubError } from "./errors.ts";
import { GitAccess, type RepositoryOnGitHub } from "./gitAccess.ts";
import { GitHubApp } from "./GitHubApp.ts";
import { GitHubRepository, type UserPermissions } from "./fields.ts";
import { GitHubRest } from "./GitHubRest.ts";
import { makeSettledCache } from "../cache/settledCache.ts";

const ReachableRepository = Schema.Struct({
  gitHubRepository: GitHubRepository,
  installationId: Schema.Int,
});
type ReachableRepository = typeof ReachableRepository.Type;

class PushAccessKey extends Data.Class<{
  readonly userId: UserId;
  readonly owner: string;
  readonly name: string;
}> {}

class ScopedTokenKey extends Data.Class<{
  readonly userId: UserId;
  readonly owner: string;
  readonly githubRepositoryId: number;
}> {}

/**
 * What a sandbox's token does in its one repository, as its creator: everything a coding agent
 * needs, workflows included, and reading CI. Members who can change the recipe can read the token;
 * a member with sbx access to the repository is trusted that far.
 */
const SANDBOX_USER_PERMISSIONS: UserPermissions = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
  workflows: "write",
  actions: "read",
  checks: "read",
  statuses: "read",
};

const MATCHES = 20;
const REACHABLE_REPOSITORIES_TTL = Duration.minutes(1);
const REACHABLE_REPOSITORIES_CAPACITY = 1000;
/** git and gh in a sandbox ask on every call; a rename on GitHub shows within this. */
const SANDBOX_PEOPLE_TTL = Duration.minutes(10);
const SANDBOX_PEOPLE_CAPACITY = 1000;

/** `owner/name`, or a GitHub URL of a repository or of anything in it. */
const REPOSITORY_PATH =
  /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/.*)?$/u;

/** With a person's token, GitHub refusing it is a broken link; any other failure is a defect. */
const brokenWhenRefused = <A, R>(call: Effect.Effect<A, GitHubError, R>) =>
  call.pipe(
    Effect.catchTag("GitHubError", (error) => {
      if (error.failure !== "unauthorized") return Effect.die(error);
      return Effect.fail(
        new GitHubLinkBroken({
          message: "GitHub no longer accepts your link to sbx. Link GitHub again.",
        }),
      );
    }),
  );

const repositoryPathOf = (query: string) => {
  const matched = REPOSITORY_PATH.exec(query);
  if (matched === null) return null;
  const [, owner, name] = matched;
  if (owner === undefined || name === undefined) return null;
  return { owner, name };
};

const dateOf = (timestamp: string | null) => {
  if (timestamp === null) return null;
  return new Date(timestamp);
};

const matchOf = (
  gitHubRepository: GitHubRepository,
  installationId: number | null,
): GitHubRepositoryMatch => ({
  githubId: gitHubRepository.id,
  owner: gitHubRepository.owner.login,
  name: gitHubRepository.name,
  defaultBranch: gitHubRepository.default_branch,
  private: gitHubRepository.private,
  installationId,
  canPush: gitHubRepository.permissions?.push ?? false,
  pushedAt: dateOf(gitHubRepository.pushed_at),
});

const byNewestPush = (
  leftReachableRepository: ReachableRepository,
  rightReachableRepository: ReachableRepository,
) =>
  (rightReachableRepository.gitHubRepository.pushed_at ?? "").localeCompare(
    leftReachableRepository.gitHubRepository.pushed_at ?? "",
  );

const installationOf = (
  reachable: ReadonlyArray<ReachableRepository>,
  gitHubRepository: GitHubRepository,
) =>
  reachable.find((candidate) => candidate.gitHubRepository.id === gitHubRepository.id)
    ?.installationId ?? null;

/** The first match of each repository, in order. */
const withoutRepeats = (githubRepositoryMatches: ReadonlyArray<GitHubRepositoryMatch>) =>
  githubRepositoryMatches.filter(
    (githubRepositoryMatch, index) =>
      githubRepositoryMatches.findIndex(
        (earlierMatch) => earlierMatch.githubId === githubRepositoryMatch.githubId,
      ) === index,
  );

const repositoryNotFoundMessage = (fullName: string, linked: boolean) => {
  if (linked) return `GitHub has no repository ${fullName} that you can see.`;
  return `GitHub has no public repository ${fullName}. To add a private one, link GitHub under Settings → Account.`;
};

export class GitHub extends Context.Service<GitHub>()("@sbx/server/github/GitHub", {
  make: Effect.gen(function* () {
    const config = yield* ServerConfig;
    const auth = yield* Auth;
    const authStore = yield* AuthStore;
    const githubRest = yield* GitHubRest;
    const installationTokens = yield* GitHubApp;
    const accountSettingsUrl = new URL("/settings/profile", config.authUrl).href;

    /** Null while this sbx has no GitHub App: no signing in with GitHub, public repositories only. */
    const githubApp = Effect.succeed(
      Option.getOrNull(Option.map(config.githubApp, ({ slug }) => ({ slug }))),
    );

    /** Asks GitHub, so the name and picture are the ones the person has there now. */
    const linkedAccount = Effect.fn("GitHub.linkedAccount")(function* (userId: UserId) {
      if (Option.isNone(config.githubApp)) {
        return yield* new GitHubNotLinked({ message: "This sbx has no GitHub App." });
      }
      const userToken = yield* auth.githubTokenFor(userId);
      const githubUser = yield* brokenWhenRefused(githubRest.authenticatedUser(userToken));
      return { login: githubUser.login, name: githubUser.name, avatarUrl: githubUser.avatar_url };
    });

    /** The person's token; null when they haven't linked GitHub or this sbx has no App. */
    const userTokenOf = Effect.fnUntraced(function* (userId: UserId) {
      if (Option.isNone(config.githubApp)) return null;
      return yield* auth
        .githubTokenFor(userId)
        .pipe(Effect.catchTag("GitHubNotLinked", () => Effect.succeed(null)));
    });

    /** The repositories the person reaches through the App's installations, with the installation. */
    const reachableRepositories = yield* makeSettledCache(
      Effect.fnUntraced(function* (userId: UserId) {
        const userToken = yield* userTokenOf(userId);
        if (userToken === null) return [];
        const installations = yield* brokenWhenRefused(githubRest.installations(userToken));
        const repositoriesByInstallation = yield* Effect.forEach(
          installations,
          (installation) =>
            brokenWhenRefused(githubRest.installationRepositories(userToken, installation.id)).pipe(
              Effect.map((gitHubRepositories) =>
                gitHubRepositories.map((gitHubRepository): ReachableRepository => ({
                  gitHubRepository,
                  installationId: installation.id,
                })),
              ),
            ),
          { concurrency: 4 },
        );
        return repositoriesByInstallation.flat();
      }),
      {
        capacity: REACHABLE_REPOSITORIES_CAPACITY,
        timeToLive: (exit) => {
          if (Exit.isSuccess(exit)) return REACHABLE_REPOSITORIES_TTL;
          return Duration.zero;
        },
      },
    );

    const namedMatches = Effect.fnUntraced(function* (
      repositoryPath: { readonly owner: string; readonly name: string } | null,
      userToken: Redacted.Redacted | null,
      reachable: ReadonlyArray<ReachableRepository>,
    ) {
      if (repositoryPath === null) return [];
      const gitHubRepository = yield* brokenWhenRefused(
        githubRest.repository(repositoryPath.owner, repositoryPath.name, userToken),
      );
      if (gitHubRepository === null) return [];
      return [matchOf(gitHubRepository, installationOf(reachable, gitHubRepository))];
    });

    /** GitHub's search of repositories by name, for public ones no installation reaches. */
    const searchedMatches = Effect.fnUntraced(function* (
      query: string,
      userToken: Redacted.Redacted,
      reachable: ReadonlyArray<ReachableRepository>,
    ) {
      if (query.length < 2 || repositoryPathOf(query) !== null) return [];
      const gitHubRepositories = yield* brokenWhenRefused(
        githubRest.searchRepositories(userToken, `${query} in:name`),
      );
      // A search result's owner is null once its account is gone; nothing can be added from it.
      return gitHubRepositories.flatMap(({ owner, ...searchedRepository }) => {
        if (owner === null) return [];
        const gitHubRepository = { ...searchedRepository, owner };
        return [matchOf(gitHubRepository, installationOf(reachable, gitHubRepository))];
      });
    });

    const searchRepositories = Effect.fn("GitHub.searchRepositories")(function* (
      userId: UserId,
      query: string,
    ) {
      const trimmedQuery = query.trim();
      const repositoryPath = repositoryPathOf(trimmedQuery);
      const userToken = yield* userTokenOf(userId);
      if (userToken === null) return yield* namedMatches(repositoryPath, null, []);
      // Opening the search reads the list anew, so an installation made on GitHub just now counts.
      if (trimmedQuery === "") yield* reachableRepositories.invalidate(userId);
      const reachable = yield* reachableRepositories.get(userId);
      const loweredQuery = trimmedQuery.toLowerCase();
      const reachableMatches = reachable
        .filter(({ gitHubRepository }) =>
          `${gitHubRepository.owner.login}/${gitHubRepository.name}`
            .toLowerCase()
            .includes(loweredQuery),
        )
        .toSorted(byNewestPush)
        .map(({ gitHubRepository, installationId }) => matchOf(gitHubRepository, installationId));
      return withoutRepeats([
        ...(yield* namedMatches(repositoryPath, userToken, reachable)),
        ...reachableMatches,
        ...(yield* searchedMatches(trimmedQuery, userToken, reachable)),
      ]).slice(0, MATCHES);
    });

    /**
     * What sbx records of a repository it adds, from GitHub. A private one needs an installation
     * that reaches it and the person's push access.
     */
    const repositoryToAdd = Effect.fn("GitHub.repositoryToAdd")(function* (
      userId: UserId,
      owner: string,
      name: string,
    ) {
      const userToken = yield* userTokenOf(userId);
      const gitHubRepository = yield* brokenWhenRefused(
        githubRest.repository(owner, name, userToken),
      );
      if (gitHubRepository === null) {
        return yield* new GitHubRepositoryNotFound({
          message: repositoryNotFoundMessage(fullNameOf({ owner, name }), userToken !== null),
        });
      }
      let installationId: number | null = null;
      if (userToken !== null) {
        installationId = installationOf(yield* reachableRepositories.get(userId), gitHubRepository);
      }
      const fullName = `${gitHubRepository.owner.login}/${gitHubRepository.name}`;
      if (gitHubRepository.private && installationId === null) {
        return yield* new GitHubAppNotInstalled({
          message: `sbx's GitHub App can't reach ${fullName}. Install it on ${gitHubRepository.owner.login} with this repository, then add it.`,
        });
      }
      if (gitHubRepository.private && gitHubRepository.permissions?.push !== true) {
        return yield* new PushAccessRequired({
          message: `Adding a private repository takes push access to it, which you don't have on ${fullName}.`,
        });
      }
      const addedWithPushAccess = gitHubRepository.permissions?.push === true;
      if (!addedWithPushAccess) installationId = null;
      return {
        githubId: gitHubRepository.id,
        owner: gitHubRepository.owner.login,
        name: gitHubRepository.name,
        defaultBranch: gitHubRepository.default_branch,
        githubInstallationId: installationId,
        addedWithPushAccess,
        private: gitHubRepository.private,
      };
    });

    const sandboxPeople = yield* makeSettledCache(
      Effect.fnUntraced(function* (userId: UserId) {
        const userToken = yield* auth.githubTokenFor(userId);
        const githubUser = yield* githubRest.authenticatedUser(userToken);
        return {
          login: githubUser.login,
          name: githubUser.name ?? githubUser.login,
          email: `${githubUser.id}+${githubUser.login}@users.noreply.github.com`,
        };
      }),
      {
        capacity: SANDBOX_PEOPLE_CAPACITY,
        timeToLive: (exit) => {
          if (Exit.isSuccess(exit)) return SANDBOX_PEOPLE_TTL;
          return Duration.zero;
        },
      },
    );

    /**
     * Whether the person may push to the repository on GitHub. Their sandbox pushes only while they
     * can, with their token narrowed to it, or the App's when GitHub won't narrow theirs.
     */
    const pushAccesses = yield* makeSettledCache(
      Effect.fnUntraced(function* (pushAccessKey: PushAccessKey) {
        const userToken = yield* auth.githubTokenFor(pushAccessKey.userId);
        const gitHubRepository = yield* githubRest
          .repository(pushAccessKey.owner, pushAccessKey.name, userToken)
          .pipe(
            Effect.mapError((error): GitHubError | GitHubLinkBroken => {
              if (error.failure === "unauthorized")
                return new GitHubLinkBroken({
                  message: "GitHub no longer accepts your link to sbx. Link GitHub again.",
                });
              return error;
            }),
          );
        if (gitHubRepository?.permissions?.push === true) return "pushes" as const;
        return "can't push" as const;
      }),
      {
        capacity: SANDBOX_PEOPLE_CAPACITY,
        timeToLive: (exit) => {
          if (Exit.isSuccess(exit)) return SANDBOX_PEOPLE_TTL;
          return Duration.zero;
        },
      },
    );

    /**
     * The creator's token narrowed to the sandbox's repository. Kept no longer than ten minutes,
     * since refreshing the person's own token may end the ones scoped from it.
     */
    const scopedUserTokens = yield* makeSettledCache(
      Effect.fnUntraced(function* (scopedTokenKey: ScopedTokenKey) {
        if (Option.isNone(config.githubApp)) {
          return yield* Effect.die(new Error("This sbx has no GitHub App."));
        }
        const userToken = yield* auth.githubTokenFor(scopedTokenKey.userId);
        return yield* githubRest.scopeUserToken(
          config.githubApp.value,
          userToken,
          scopedTokenKey.owner,
          scopedTokenKey.githubRepositoryId,
          SANDBOX_USER_PERMISSIONS,
        );
      }),
      {
        capacity: SANDBOX_PEOPLE_CAPACITY,
        timeToLive: (exit) => {
          if (Exit.isFailure(exit)) return Duration.zero;
          if (exit.value.expiresAt === null) return SANDBOX_PEOPLE_TTL;
          return Duration.min(
            SANDBOX_PEOPLE_TTL,
            Duration.millis(Math.max(0, exit.value.expiresAt.getTime() - Date.now() - 60_000)),
          );
        },
      },
    );

    /** Null when the person hasn't linked GitHub, or GitHub doesn't answer: commits keep git's name. */
    const sandboxPerson = Effect.fn("GitHub.sandboxPerson")(function* (userId: UserId) {
      if (Option.isNone(config.githubApp)) return null;
      return yield* sandboxPeople.get(userId).pipe(
        Effect.catchTags({
          GitHubNotLinked: () => Effect.succeed(null),
          GitHubLinkBroken: () => Effect.succeed(null),
          GitHubError: () => Effect.succeed(null),
        }),
      );
    });

    /**
     * Whether a member of the organization can push to the repository on GitHub now: "unknown"
     * when GitHub didn't answer for someone and nobody else could, so nothing is decided on it.
     */
    const teamPushAccess = Effect.fn("GitHub.teamPushAccess")(function* (
      organizationId: OrganizationId,
      repositoryOnGitHub: { readonly owner: string; readonly name: string },
    ) {
      const memberAccesses = yield* Effect.forEach(
        yield* authStore.memberIdsOf(organizationId),
        (userId) =>
          pushAccesses
            .get(
              new PushAccessKey({
                userId,
                owner: repositoryOnGitHub.owner,
                name: repositoryOnGitHub.name,
              }),
            )
            .pipe(
              Effect.catchTags({
                GitHubNotLinked: () => Effect.succeed("can't push" as const),
                GitHubLinkBroken: () => Effect.succeed("can't push" as const),
                GitHubError: () => Effect.succeed("unanswered" as const),
              }),
            ),
        { concurrency: 4 },
      );
      if (memberAccesses.includes("pushes")) return "pushes" as const;
      if (memberAccesses.includes("unanswered")) return "unknown" as const;
      return "nobody" as const;
    });

    /** The App's read-only token for the repository, or none, with why the sandbox can't push. */
    const readOnlyAccess = Effect.fnUntraced(function* (
      repositoryOnGitHub: RepositoryOnGitHub,
      note: string,
    ) {
      const gitAccess = yield* installationTokens.gitAccess(repositoryOnGitHub);
      if (GitAccess.$is("InstallationToken")(gitAccess)) {
        return { token: gitAccess.token, person: null, note };
      }
      return { token: null, person: null, note: [note, gitAccess.refusal].join(" ").trim() };
    });

    /** A pull request's sandbox has no creator: it reads as the App, since anyone may push to it. */
    const sandboxAccess = Effect.fn("GitHub.sandboxAccess")(function* (
      creatorUserId: UserId | null,
      repositoryOnGitHub: RepositoryOnGitHub,
    ): Effect.fn.Return<SandboxGitHubAccess> {
      if (Option.isNone(config.githubApp)) {
        return {
          token: null,
          person: null,
          note: "This sbx has no GitHub App, so git in its sandboxes reads public repositories only and can't push.",
        };
      }
      if (creatorUserId === null) {
        return yield* readOnlyAccess(
          repositoryOnGitHub,
          `This sandbox previews a pull request, so it reads ${fullNameOf(repositoryOnGitHub)} as sbx's App and can't push.`,
        );
      }
      const fullName = fullNameOf(repositoryOnGitHub);
      const creatorPushAccess = yield* pushAccesses
        .get(
          new PushAccessKey({
            userId: creatorUserId,
            owner: repositoryOnGitHub.owner,
            name: repositoryOnGitHub.name,
          }),
        )
        .pipe(
          Effect.catchTags({
            GitHubNotLinked: () => Effect.succeed("unlinked" as const),
            GitHubLinkBroken: () => Effect.succeed("unlinked" as const),
            GitHubError: () => Effect.succeed("unanswered" as const),
          }),
        );
      if (creatorPushAccess === "unanswered") {
        return yield* readOnlyAccess(
          repositoryOnGitHub,
          `GitHub didn't say whether the person who created this sandbox can push to ${fullName}, so it reads it for now; try again in a moment.`,
        );
      }
      if (creatorPushAccess === "unlinked") {
        return yield* readOnlyAccess(
          repositoryOnGitHub,
          `This sandbox reads ${fullName} and can't push until the person who created it links GitHub to sbx (Settings → Account, ${accountSettingsUrl}).`,
        );
      }
      if (creatorPushAccess === "can't push") {
        return yield* readOnlyAccess(
          repositoryOnGitHub,
          `This sandbox reads ${fullName} and can't push: the person who created it can't push to it on GitHub.`,
        );
      }
      if (repositoryOnGitHub.githubId !== null) {
        const scopedUserToken = yield* scopedUserTokens
          .get(
            new ScopedTokenKey({
              userId: creatorUserId,
              owner: repositoryOnGitHub.owner,
              githubRepositoryId: repositoryOnGitHub.githubId,
            }),
          )
          .pipe(
            Effect.tapError((error) =>
              Effect.logWarning(
                `GitHub didn't scope the creator's token to ${fullName}; the sandbox pushes as sbx's App.`,
                error,
              ),
            ),
            Effect.option,
          );
        if (Option.isSome(scopedUserToken)) {
          return {
            token: scopedUserToken.value.token,
            person: yield* sandboxPerson(creatorUserId),
            note: null,
          };
        }
      }
      const pushAccess = yield* installationTokens.sandboxAccess(repositoryOnGitHub);
      if (GitAccess.$is("Anonymous")(pushAccess)) {
        return yield* readOnlyAccess(
          repositoryOnGitHub,
          pushAccess.refusal ??
            `This sandbox reads ${fullName} and can't push: GitHub didn't narrow its creator's token to it, and no installation of sbx's App reaches it.`,
        );
      }
      return { token: pushAccess.token, person: yield* sandboxPerson(creatorUserId), note: null };
    });

    return {
      githubApp,
      linkedAccount,
      searchRepositories,
      repositoryToAdd,
      sandboxPerson,
      sandboxAccess,
      readOnlyAccess,
      teamPushAccess,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Auth.layer),
    Layer.provide(AuthStore.layer),
    Layer.provide(GitHubApp.layer),
    Layer.provide(GitHubRest.layer),
    Layer.provide(ServerConfig.layer),
  );
}
