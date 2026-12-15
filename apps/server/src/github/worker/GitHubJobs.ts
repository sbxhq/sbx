import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { newId } from "@sbx/contract";

import { Auth } from "../../auth/Auth.ts";
import { RepositorySync } from "../../repository/RepositorySync.ts";
import { PullRequestSandbox } from "../../sandbox/PullRequestSandbox.ts";
import { ServerConfig } from "../../ServerConfig.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { GitHubApp } from "../GitHubApp.ts";
import { GitHubApply, GitHubApplyJob, githubKeyOf, GitHubEvent } from "../messages.ts";
import type { GitHubRepository } from "../fields.ts";

const factsOf = (gitHubRepository: GitHubRepository) => ({
  githubId: gitHubRepository.id,
  owner: gitHubRepository.owner.login,
  name: gitHubRepository.name,
  defaultBranch: gitHubRepository.default_branch,
  private: gitHubRepository.private,
});

/**
 * The App's installations, and the pull requests of repositories that give them sandboxes, read
 * anew from GitHub: an installation when an event says it changed, and all of it every hour, since
 * GitHub doesn't send a failed delivery again by itself and an App without a webhook gets none.
 */
export class GitHubJobs extends Context.Service<GitHubJobs>()(
  "@sbx/server/github/worker/GitHubJobs",
  {
    make: Effect.gen(function* () {
      const config = yield* ServerConfig;
      const githubApp = yield* GitHubApp;
      const repositorySync = yield* RepositorySync;
      const outbox = yield* Outbox;
      const pullRequestSandbox = yield* PullRequestSandbox;
      const auth = yield* Auth;

      const syncInstallation = Effect.fn("GitHubJobs.syncInstallation")(function* (
        installationId: number,
      ) {
        if ((yield* githubApp.installation(installationId)) === null) {
          return yield* repositorySync.detach(installationId, null);
        }
        const { githubRepositories, complete } =
          yield* githubApp.reachedRepositories(installationId);
        // An installation that reaches more than sbx reads loses nothing it didn't list.
        if (!complete)
          return yield* repositorySync.record(installationId, githubRepositories.map(factsOf));
        yield* repositorySync.syncInstallation(installationId, githubRepositories.map(factsOf));
      });

      /** The installations sbx's repositories name, and any that reaches one of the others now. */
      const reconcile = Effect.fn("GitHubJobs.reconcile")(function* () {
        if (Option.isNone(config.githubApp)) return;
        const { installationIds, unreachedRepositories } = yield* repositorySync.githubReferences();
        const reachingInstallations = yield* Effect.forEach(
          unreachedRepositories,
          ({ owner, name }) =>
            githubApp.repositoryInstallation(owner, name).pipe(
              Effect.map((installation) => installation?.id ?? null),
              Effect.catchTag("GitHubError", (error) =>
                Effect.logWarning("Looking for a repository's installation failed", {
                  repository: `${owner}/${name}`,
                  message: error.message,
                }).pipe(Effect.as(null)),
              ),
            ),
          { concurrency: 4 },
        );
        const toSync = [...installationIds];
        for (const installationId of reachingInstallations) {
          if (installationId !== null && !toSync.includes(installationId))
            toSync.push(installationId);
        }
        // Queue each installation with the events GitHub sends for it.
        const reconcileId = newId("reconcile");
        yield* Effect.forEach(
          toSync,
          (installationId) => {
            const gitHubEvent = GitHubEvent.cases.InstallationChanged.make({ installationId });
            return outbox.enqueue(GitHubApplyJob, {
              queue: githubKeyOf(gitHubEvent),
              deduplicationKey: `${reconcileId}:${installationId}`,
              organizationId: null,
              payload: GitHubApply.make({ gitHubEvent }),
            });
          },
          { discard: true },
        );
        yield* Effect.forEach(
          yield* repositorySync.pullRequestRepositories(null),
          (pullRequestRepository) =>
            pullRequestSandbox.reconcileRepository(pullRequestRepository).pipe(
              Effect.catchTag("GitHubError", (error) =>
                Effect.logWarning("Reconciling a repository's pull request sandboxes failed", {
                  repository: `${pullRequestRepository.owner}/${pullRequestRepository.name}`,
                  message: error.message,
                }),
              ),
            ),
          { concurrency: 2, discard: true },
        );
      });

      /** What sbx does for a `GitHubApply` job: a delivery to the App's webhook, or the reconcile's. */
      const applyEvent = (gitHubEvent: GitHubEvent) =>
        GitHubEvent.match(gitHubEvent, {
          // Read anew rather than from the event's lists: switching an installation from all
          // repositories to some sends `added` with the ones picked and names none it dropped.
          InstallationChanged: ({ installationId }) => syncInstallation(installationId),
          InstallationDeleted: ({ installationId }) => repositorySync.detach(installationId, null),
          RepositoryChanged: ({ installationId, facts }) =>
            repositorySync.record(installationId, [facts]),
          RepositoryDeleted: ({ installationId, githubRepositoryId }) =>
            repositorySync.detach(installationId, [githubRepositoryId]),
          AuthorizationRevoked: ({ githubUserId }) => auth.breakGitHubLink(githubUserId),
          DefaultBranchPushed: ({ githubRepositoryId, defaultBranch, head }) =>
            repositorySync.recordPushedHead(githubRepositoryId, defaultBranch, head),
          // For every organization's copy of the repository whose pull requests get sandboxes.
          PullRequestChanged: ({ githubRepositoryId, pullRequest, labeledBy, pushedBy }) =>
            repositorySync.pullRequestRepositories(githubRepositoryId).pipe(
              Effect.flatMap((pullRequestRepositories) =>
                Effect.forEach(
                  pullRequestRepositories,
                  (pullRequestRepository) =>
                    pullRequestSandbox.applyPullRequest(pullRequestRepository, pullRequest, {
                      labeledBy,
                      pushedBy,
                      reportsWhy: true,
                    }),
                  { discard: true },
                ),
              ),
            ),
        });

      return { syncInstallation, reconcile, applyEvent };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(GitHubApp.layer),
    Layer.provide(PullRequestSandbox.layer),
    Layer.provide(RepositorySync.layer),
    Layer.provide(ServerConfig.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(Auth.layer),
  );
}
