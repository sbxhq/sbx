import {
  ConnectionId,
  OrganizationId,
  PullRequestSandboxSettings,
  PullRequestSandboxSetting,
  RepositoryId,
  type UserId,
  fullNameOf,
} from "@sbx/contract";
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, type SQL, sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { members } from "../auth/schema.ts";
import { Database } from "../database/Database.ts";
import { RepositoryOnGitHub } from "../github/gitAccess.ts";
import { repositories } from "./schema.ts";

/** A repository as GitHub has it now, by GitHub's id for it. */
export const GitHubRepositoryFacts = Schema.Struct({
  githubId: Schema.Int,
  owner: Schema.String,
  name: Schema.String,
  defaultBranch: Schema.String,
  private: Schema.Boolean,
});
export type GitHubRepositoryFacts = typeof GitHubRepositoryFacts.Type;

/** A repository whose pull requests get sandboxes. */
export const PullRequestRepository = Schema.Struct({
  ...RepositoryOnGitHub.fields,
  id: RepositoryId,
  organizationId: OrganizationId,
  connectionId: Schema.NullOr(ConnectionId),
  pullRequestSandboxes: PullRequestSandboxSetting,
});
export type PullRequestRepository = typeof PullRequestRepository.Type;

/**
 * Keeps every organization's repositories as GitHub has them: renamed, transferred, a new default
 * branch, made private or public, and which of the App's installations reaches each. A repository
 * is found by its GitHub id, in every organization that added it.
 */
export class RepositorySync extends Context.Service<RepositorySync>()(
  "@sbx/server/repository/RepositorySync",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;

      const recordedAmong = (githubIds: ReadonlyArray<number>) =>
        database
          .select({
            id: repositories.id,
            organizationId: repositories.organizationId,
            githubId: repositories.githubId,
            owner: repositories.owner,
            name: repositories.name,
            defaultBranch: repositories.defaultBranch,
            private: repositories.private,
            githubInstallationId: repositories.githubInstallationId,
            defaultBranchHead: repositories.defaultBranchHead,
            addedWithPushAccess: repositories.addedWithPushAccess,
            pushAccessLostAt: repositories.pushAccessLostAt,
          })
          .from(repositories)
          .where(inArray(repositories.githubId, [...githubIds]))
          .pipe(Effect.orDie);

      type RecordedRepository = Effect.Success<ReturnType<typeof recordedAmong>>[number];

      const update = (
        recordedRepository: RecordedRepository,
        changes: Partial<RecordedRepository>,
      ) =>
        database
          .update(repositories)
          .set(changes)
          .where(eq(repositories.id, recordedRepository.id))
          .pipe(Effect.orDie);

      /** Whether another repository of the organization already has that name. */
      const nameTaken = Effect.fnUntraced(function* (
        recordedRepository: RecordedRepository,
        owner: string,
        name: string,
      ) {
        const [namesake] = yield* database
          .select({ id: repositories.id })
          .from(repositories)
          .where(
            and(
              eq(repositories.organizationId, recordedRepository.organizationId),
              ne(repositories.id, recordedRepository.id),
              eq(sql`lower(${repositories.owner})`, owner.toLowerCase()),
              eq(sql`lower(${repositories.name})`, name.toLowerCase()),
            ),
          )
          .pipe(Effect.orDie);
        return namesake !== undefined;
      });

      const recordOne = Effect.fnUntraced(function* (
        installationId: number,
        recordedRepository: RecordedRepository,
        gitHubRepositoryFacts: GitHubRepositoryFacts,
      ) {
        // The old branch's commit says nothing about the new one's.
        let { defaultBranchHead } = recordedRepository;
        if (gitHubRepositoryFacts.defaultBranch !== recordedRepository.defaultBranch) {
          defaultBranchHead = null;
        }
        // An organization whose repository no one who could push added, or where nobody can push to
        // it anymore, never gets the installation.
        let githubInstallationId: number | null = null;
        if (
          recordedRepository.addedWithPushAccess &&
          recordedRepository.pushAccessLostAt === null
        ) {
          githubInstallationId = installationId;
        }
        const kept = {
          defaultBranch: gitHubRepositoryFacts.defaultBranch,
          private: gitHubRepositoryFacts.private,
          githubInstallationId,
          defaultBranchHead,
        };
        const renamed =
          gitHubRepositoryFacts.owner !== recordedRepository.owner ||
          gitHubRepositoryFacts.name !== recordedRepository.name;
        const unchanged =
          kept.defaultBranch === recordedRepository.defaultBranch &&
          kept.private === recordedRepository.private &&
          kept.githubInstallationId === recordedRepository.githubInstallationId &&
          kept.defaultBranchHead === recordedRepository.defaultBranchHead;
        if (!renamed && unchanged) return;
        if (!renamed) return yield* update(recordedRepository, kept);
        if (
          yield* nameTaken(
            recordedRepository,
            gitHubRepositoryFacts.owner,
            gitHubRepositoryFacts.name,
          )
        ) {
          yield* Effect.logWarning(
            "Kept a repository's old name: the organization has its new one",
            {
              repositoryId: recordedRepository.id,
              githubName: fullNameOf(gitHubRepositoryFacts),
            },
          );
          return yield* update(recordedRepository, kept);
        }
        yield* update(recordedRepository, {
          ...kept,
          owner: gitHubRepositoryFacts.owner,
          name: gitHubRepositoryFacts.name,
        });
      });

      /** Writes only what changed, so a repeated event or reconcile writes nothing. */
      const record = Effect.fn("RepositorySync.record")(function* (
        installationId: number,
        githubRepositories: ReadonlyArray<GitHubRepositoryFacts>,
      ) {
        if (githubRepositories.length === 0) return;
        const recordedRepositories = yield* recordedAmong(
          githubRepositories.map(({ githubId }) => githubId),
        );
        yield* Effect.forEach(recordedRepositories, (recordedRepository) => {
          const facts = githubRepositories.find(
            ({ githubId }) => githubId === recordedRepository.githubId,
          );
          if (facts === undefined) return Effect.void;
          return recordOne(installationId, recordedRepository, facts);
        });
      });

      const forget = (lost: SQL | undefined) =>
        database
          .update(repositories)
          .set({ githubInstallationId: null })
          .where(lost)
          .pipe(Effect.orDie);

      /**
       * The installation no longer reaches these, or anything when `githubIds` is null (uninstalled).
       * A repository another installation reaches by now keeps that one.
       */
      const detach = Effect.fn("RepositorySync.detach")(function* (
        installationId: number,
        githubIds: ReadonlyArray<number> | null,
      ) {
        const reached = eq(repositories.githubInstallationId, installationId);
        if (githubIds === null) return yield* forget(reached);
        if (githubIds.length === 0) return;
        yield* forget(and(reached, inArray(repositories.githubId, [...githubIds])));
      });

      /** Everything the installation reaches, read from GitHub: what it no longer lists, it lost. */
      const syncInstallation = Effect.fn("RepositorySync.syncInstallation")(function* (
        installationId: number,
        githubRepositories: ReadonlyArray<GitHubRepositoryFacts>,
      ) {
        yield* record(installationId, githubRepositories);
        const reached = eq(repositories.githubInstallationId, installationId);
        if (githubRepositories.length === 0) return yield* forget(reached);
        yield* forget(
          and(
            reached,
            notInArray(
              repositories.githubId,
              githubRepositories.map(({ githubId }) => githubId),
            ),
          ),
        );
      });

      /** Only while `branch` is still the default branch sbx has for it. */
      const recordHead = (repository: SQL | undefined, branch: string, head: string) =>
        database
          .update(repositories)
          .set({ defaultBranchHead: head })
          .where(and(repository, eq(repositories.defaultBranch, branch)))
          .pipe(Effect.asVoid, Effect.orDie);

      /** A push to the branch, in every organization's repository with that GitHub id. */
      const recordPushedHead = Effect.fn("RepositorySync.recordPushedHead")(function* (
        githubId: number,
        branch: string,
        head: string,
      ) {
        yield* recordHead(eq(repositories.githubId, githubId), branch, head);
      });

      const recordReadHead = Effect.fn("RepositorySync.recordReadHead")(function* (
        repositoryId: RepositoryId,
        branch: string,
        head: string,
      ) {
        yield* recordHead(eq(repositories.id, repositoryId), branch, head);
      });

      /**
       * What the hourly reconcile reads anew: the installations sbx's repositories name, and the
       * repositories no installation reaches, which one may reach by now.
       */
      const githubReferences = Effect.fn("RepositorySync.githubReferences")(function* () {
        const referencingRepositories = yield* database
          .selectDistinct({
            githubInstallationId: repositories.githubInstallationId,
            owner: repositories.owner,
            name: repositories.name,
          })
          .from(repositories)
          .where(
            and(
              isNotNull(repositories.githubId),
              eq(repositories.addedWithPushAccess, true),
              isNull(repositories.pushAccessLostAt),
            ),
          )
          .pipe(Effect.orDie);
        const installationIds = referencingRepositories.flatMap(({ githubInstallationId }) => {
          if (githubInstallationId === null) return [];
          return [githubInstallationId];
        });
        return {
          installationIds: installationIds.filter(
            (installationId, index) => installationIds.indexOf(installationId) === index,
          ),
          unreachedRepositories: referencingRepositories.filter(
            ({ githubInstallationId }) => githubInstallationId === null,
          ),
        };
      });

      /**
       * The repositories whose pull requests get sandboxes and that an installation reaches: every
       * organization's, or those with that GitHub id.
       */
      const pullRequestRepositories = Effect.fn("RepositorySync.pullRequestRepositories")(
        function* (
          githubId: number | null,
        ): Effect.fn.Return<ReadonlyArray<PullRequestRepository>> {
          const conditions = [
            ne(repositories.pullRequestSandboxes, PullRequestSandboxSettings.Off),
            isNotNull(repositories.githubInstallationId),
          ];
          if (githubId !== null) conditions.push(eq(repositories.githubId, githubId));
          return yield* database
            .select({
              id: repositories.id,
              organizationId: repositories.organizationId,
              owner: repositories.owner,
              name: repositories.name,
              githubId: repositories.githubId,
              githubInstallationId: repositories.githubInstallationId,
              connectionId: repositories.connectionId,
              pullRequestSandboxes: repositories.pullRequestSandboxes,
            })
            .from(repositories)
            .where(and(...conditions))
            .pipe(Effect.orDie);
        },
      );

      /** The repositories whose push access is checked: every organization's, or one's. */
      const pushAccessRepositories = Effect.fn("RepositorySync.pushAccessRepositories")(function* (
        organizationId: OrganizationId | null,
      ) {
        const conditions = [
          isNotNull(repositories.githubId),
          eq(repositories.addedWithPushAccess, true),
        ];
        if (organizationId !== null)
          conditions.push(eq(repositories.organizationId, organizationId));
        return yield* database
          .select({
            id: repositories.id,
            organizationId: repositories.organizationId,
            owner: repositories.owner,
            name: repositories.name,
            pushAccessLostAt: repositories.pushAccessLostAt,
          })
          .from(repositories)
          .where(and(...conditions))
          .pipe(Effect.orDie);
      });

      /** The repositories nobody could push to in the organizations the person is a member of. */
      const lostRepositoriesOf = Effect.fn("RepositorySync.lostRepositoriesOf")(function* (
        userId: UserId,
      ) {
        return yield* database
          .select({
            id: repositories.id,
            organizationId: repositories.organizationId,
            owner: repositories.owner,
            name: repositories.name,
            pushAccessLostAt: repositories.pushAccessLostAt,
          })
          .from(repositories)
          .innerJoin(members, eq(members.organizationId, repositories.organizationId))
          .where(and(eq(members.userId, userId), isNotNull(repositories.pushAccessLostAt)))
          .pipe(Effect.orDie);
      });

      /**
       * Nobody in the organization can push to it: it keeps no installation until someone can again.
       */
      const recordPushAccessLost = Effect.fn("RepositorySync.recordPushAccessLost")(function* (
        repositoryId: RepositoryId,
      ) {
        yield* database
          .update(repositories)
          .set({ pushAccessLostAt: sql`now()`, githubInstallationId: null })
          .where(and(eq(repositories.id, repositoryId), isNull(repositories.pushAccessLostAt)))
          .pipe(Effect.orDie);
      });

      const recordPushAccessRegained = Effect.fn("RepositorySync.recordPushAccessRegained")(
        function* (repositoryId: RepositoryId) {
          yield* database
            .update(repositories)
            .set({ pushAccessLostAt: null })
            .where(eq(repositories.id, repositoryId))
            .pipe(Effect.orDie);
        },
      );

      return {
        record,
        pushAccessRepositories,
        lostRepositoriesOf,
        recordPushAccessLost,
        recordPushAccessRegained,
        detach,
        syncInstallation,
        recordPushedHead,
        recordReadHead,
        githubReferences,
        pullRequestRepositories,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(Database.layer));
}
