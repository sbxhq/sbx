import {
  BranchesUnavailable,
  LISTED_BRANCHES,
  type AddRepository,
  checkRecipe,
  type ConnectionId,
  GitHubAppNotInstalled,
  NoConnection,
  type OrganizationId,
  type PreviewAccess,
  type PullRequestSandboxSetting,
  PullRequestSandboxSettings,
  type RecipeFiles,
  RecipeInvalid,
  RepositoryAlreadyAdded,
  type RepositoryId,
  RepositoryInUse,
  RepositoryNotFound,
  STARTER_RECIPE,
  type UserId,
} from "@sbx/contract";
import { and, asc, count, eq, type SQL } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { BillingPlan } from "../billing/BillingPlan.ts";
import { Database } from "../database/Database.ts";
import { GitHub } from "../github/GitHub.ts";
import { GitHubApp } from "../github/GitHubApp.ts";
import { Image } from "../image/Image.ts";
import { Connection } from "../connection/Connection.ts";
import { PullRequestSandbox } from "../sandbox/PullRequestSandbox.ts";
import { SandboxStore } from "../sandbox/SandboxStore.ts";
import { RepositoryVariable } from "./RepositoryVariable.ts";
import { recipes, repositories, repositoryVariables } from "./schema.ts";
import { Template } from "./Template.ts";

const repositoryNotFound = new RepositoryNotFound({ message: "There is no such repository." });

/** The organization's repositories and each one's recipe. */
export class Repository extends Context.Service<Repository>()("@sbx/server/repository/Repository", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const template = yield* Template;
    const connection = yield* Connection;
    const image = yield* Image;
    const sandboxStore = yield* SandboxStore;
    const github = yield* GitHub;
    const githubApp = yield* GitHubApp;
    const pullRequestSandbox = yield* PullRequestSandbox;
    const billingPlan = yield* BillingPlan;
    const repositoryVariable = yield* RepositoryVariable;

    /** The repositories that match, oldest first. */
    const findRepositories = Effect.fnUntraced(function* (condition: SQL | undefined) {
      return yield* database
        .select({
          id: repositories.id,
          owner: repositories.owner,
          name: repositories.name,
          defaultBranch: repositories.defaultBranch,
          githubId: repositories.githubId,
          githubInstallationId: repositories.githubInstallationId,
          addedWithPushAccess: repositories.addedWithPushAccess,
          private: repositories.private,
          connectionId: repositories.connectionId,
          previewAccess: repositories.previewAccess,
          pullRequestSandboxes: repositories.pullRequestSandboxes,
          createdAt: repositories.createdAt,
          recipeSavedAt: recipes.updatedAt,
        })
        .from(repositories)
        .leftJoin(recipes, eq(recipes.repositoryId, repositories.id))
        .where(condition)
        .orderBy(asc(repositories.createdAt))
        .pipe(Effect.orDie);
    });

    const list = Effect.fn("Repository.list")(function* (organizationId: OrganizationId) {
      return yield* findRepositories(eq(repositories.organizationId, organizationId));
    });

    const get = Effect.fn("Repository.get")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
    ) {
      const [repositoryDetails] = yield* findRepositories(
        and(eq(repositories.id, repositoryId), eq(repositories.organizationId, organizationId)),
      );
      if (repositoryDetails === undefined) return yield* repositoryNotFound;
      return repositoryDetails;
    });

    /** As the App reaches it, or anonymously for a public one. */
    const listBranches = Effect.fn("Repository.listBranches")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
    ) {
      const repositoryDetails = yield* get(organizationId, repositoryId);
      const branchNames = yield* githubApp.branches(repositoryDetails, LISTED_BRANCHES).pipe(
        Effect.catchTag(
          "GitHubError",
          (error) =>
            new BranchesUnavailable({
              message: `GitHub didn't list the branches of ${repositoryDetails.owner}/${repositoryDetails.name}: ${error.message}`,
            }),
        ),
      );
      const { defaultBranch } = repositoryDetails;
      return [defaultBranch, ...branchNames.filter((branchName) => branchName !== defaultBranch)];
    });

    /** Fails unless the connection is one of the organization's. */
    const requireConnection = Effect.fnUntraced(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
    ) {
      if (!(yield* connection.hasConnection(organizationId, connectionId))) {
        return yield* new NoConnection({
          providerId: null,
          message: "The organization has no such connection.",
        });
      }
    });

    const countRepositories = Effect.fn("Repository.countRepositories")(function* (
      organizationId: OrganizationId,
    ) {
      const [counted] = yield* database
        .select({ repositories: count() })
        .from(repositories)
        .where(eq(repositories.organizationId, organizationId))
        .pipe(Effect.orDie);
      return counted?.repositories ?? 0;
    });

    const add = Effect.fn("Repository.add")(function* (
      organizationId: OrganizationId,
      userId: UserId,
      addRepository: AddRepository,
    ) {
      if (addRepository.connectionId !== null) {
        yield* requireConnection(organizationId, addRepository.connectionId);
      }
      const repositoryOnGitHub = yield* github.repositoryToAdd(
        userId,
        addRepository.owner,
        addRepository.name,
      );
      const [insertedRepository] = yield* database
        .transaction(
          Effect.fnUntraced(function* (transaction) {
            yield* billingPlan.allowRepository(organizationId, countRepositories(organizationId));
            return yield* transaction
              .insert(repositories)
              .values({
                ...repositoryOnGitHub,
                connectionId: addRepository.connectionId,
                organizationId,
                addedByUserId: userId,
              })
              .onConflictDoNothing()
              .returning({
                id: repositories.id,
                owner: repositories.owner,
                name: repositories.name,
                defaultBranch: repositories.defaultBranch,
                githubId: repositories.githubId,
                githubInstallationId: repositories.githubInstallationId,
                addedWithPushAccess: repositories.addedWithPushAccess,
                private: repositories.private,
                connectionId: repositories.connectionId,
                previewAccess: repositories.previewAccess,
                pullRequestSandboxes: repositories.pullRequestSandboxes,
                createdAt: repositories.createdAt,
              });
          }),
        )
        .pipe(Effect.catchTag(["EffectDrizzleQueryError", "SqlError"], Effect.die));
      if (insertedRepository === undefined) {
        return yield* new RepositoryAlreadyAdded({
          message: `The organization already has ${repositoryOnGitHub.owner}/${repositoryOnGitHub.name}.`,
        });
      }
      // Its template, so its sandboxes start from the recipe already built.
      if (insertedRepository.connectionId !== null) {
        yield* template.buildFirstTemplate(
          organizationId,
          insertedRepository.id,
          insertedRepository.connectionId,
        );
      }
      return { ...insertedRepository, recipeSavedAt: null };
    });

    /**
     * Moves the repository to another connection, or disconnects it. Its template on the new one is
     * built unless it has one there already; the one on the connection it leaves stays, for a
     * move back.
     */
    const changeConnection = Effect.fn("Repository.changeConnection")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
      connectionId: ConnectionId | null,
    ) {
      if (connectionId !== null) yield* requireConnection(organizationId, connectionId);
      const updatedRepositories = yield* database
        .update(repositories)
        .set({ connectionId })
        .where(
          and(eq(repositories.id, repositoryId), eq(repositories.organizationId, organizationId)),
        )
        .returning({ id: repositories.id })
        .pipe(Effect.orDie);
      if (updatedRepositories.length === 0) return yield* repositoryNotFound;
      if (connectionId !== null) {
        yield* template.buildFirstTemplate(organizationId, repositoryId, connectionId);
      }
      return yield* get(organizationId, repositoryId);
    });

    const changePreviewAccess = Effect.fn("Repository.changePreviewAccess")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
      previewAccess: PreviewAccess,
    ) {
      const updatedRepositories = yield* database
        .update(repositories)
        .set({ previewAccess })
        .where(
          and(eq(repositories.id, repositoryId), eq(repositories.organizationId, organizationId)),
        )
        .returning({ id: repositories.id })
        .pipe(Effect.orDie);
      if (updatedRepositories.length === 0) return yield* repositoryNotFound;
      return yield* get(organizationId, repositoryId);
    });

    /**
     * Which of its pull requests get sandboxes, which takes the App's installation to hear of them.
     * Its open pull requests are compared with its sandboxes at once: turned on, they get theirs;
     * turned off, theirs are deleted.
     */
    const changePullRequestSandboxes = Effect.fn("Repository.changePullRequestSandboxes")(
      function* (
        organizationId: OrganizationId,
        repositoryId: RepositoryId,
        pullRequestSandboxSetting: PullRequestSandboxSetting,
      ) {
        const repositoryDetails = yield* get(organizationId, repositoryId);
        if (
          pullRequestSandboxSetting !== PullRequestSandboxSettings.Off &&
          repositoryDetails.githubInstallationId === null
        ) {
          if (!repositoryDetails.addedWithPushAccess) {
            return yield* new GitHubAppNotInstalled({
              message: `Whoever added ${repositoryDetails.owner}/${repositoryDetails.name} to sbx couldn't push to it, so sbx doesn't act on it through the GitHub App. Someone who can push removes it and adds it again.`,
            });
          }
          return yield* new GitHubAppNotInstalled({
            message: `sbx's GitHub App doesn't reach ${repositoryDetails.owner}/${repositoryDetails.name}, so sbx hears of no pull requests there. Install the App on it first.`,
          });
        }
        yield* database
          .update(repositories)
          .set({ pullRequestSandboxes: pullRequestSandboxSetting })
          .where(
            and(eq(repositories.id, repositoryId), eq(repositories.organizationId, organizationId)),
          )
          .pipe(Effect.orDie);
        // The hourly reconcile tries again when GitHub can't be reached now.
        yield* pullRequestSandbox
          .reconcileRepository({
            ...repositoryDetails,
            organizationId,
            pullRequestSandboxes: pullRequestSandboxSetting,
          })
          .pipe(
            Effect.catchTag("GitHubError", (error) =>
              Effect.logWarning("Reconciling a repository's pull request sandboxes failed", {
                repositoryId,
                message: error.message,
              }),
            ),
          );
        return yield* get(organizationId, repositoryId);
      },
    );

    /**
     * Its recipe, variables and templates go with it, and the templates' images at their providers
     * and the variables' secret values once the rows are gone.
     */
    const remove = Effect.fn("Repository.remove")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
    ) {
      // The repository's row held (`for update`) blocks a new template or sandbox (their foreign
      // keys take a key-share lock), and its templates' `images` rows block a build recording a
      // newer image, so the images read here are the last.
      const templateImages = yield* database
        .transaction(
          Effect.fnUntraced(function* (transaction) {
            const [lockedRepository] = yield* transaction
              .select({ id: repositories.id })
              .from(repositories)
              .where(
                and(
                  eq(repositories.id, repositoryId),
                  eq(repositories.organizationId, organizationId),
                ),
              )
              .for("update");
            if (lockedRepository === undefined) return Option.none();
            // Checked under the lock: a new sandbox takes a key-share lock on the repository's
            // row through its foreign key, so none can be added between this and the delete.
            if (yield* sandboxStore.repositoryHasSandboxes(repositoryId)) {
              return yield* new RepositoryInUse({
                message: "Delete this repository's sandboxes first.",
              });
            }
            const lockedTemplates = yield* image.lockTemplatesOf(repositoryId);
            const removedVariables = yield* transaction
              .select({ id: repositoryVariables.id })
              .from(repositoryVariables)
              .where(eq(repositoryVariables.repositoryId, repositoryId));
            yield* transaction.delete(repositories).where(eq(repositories.id, repositoryId));
            // Each image's client is resolved before the commit: a connection removed right after
            // takes its key with it, and a client built now keeps the key it was built with.
            const templateClients = yield* Effect.forEach(
              lockedTemplates,
              ({ connectionId, reference }) =>
                connection.clientFor(connectionId).pipe(
                  Effect.option,
                  Effect.map((providerClient) => ({ providerClient, reference })),
                ),
            );
            return Option.some({ templateClients, removedVariables });
          }),
        )
        .pipe(Effect.catchTag(["EffectDrizzleQueryError", "SqlError"], Effect.die));
      if (Option.isNone(templateImages)) return yield* repositoryNotFound;
      const { templateClients, removedVariables } = templateImages.value;
      yield* repositoryVariable.deleteValues(
        organizationId,
        removedVariables.map(({ id }) => id),
      );
      yield* Effect.forEach(
        templateClients,
        ({ providerClient, reference }) => {
          if (reference === null || Option.isNone(providerClient)) return Effect.void;
          return providerClient.value.deleteImage(reference).pipe(Effect.ignore);
        },
        { discard: true },
      );
    });

    /** The saved recipe, or the starter until one is saved. */
    const recipe = Effect.fn("Repository.recipe")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
    ) {
      const [repositoryRecipe] = yield* database
        .select({
          dockerfile: recipes.dockerfile,
          sbxYaml: recipes.sbxYaml,
          updatedAt: recipes.updatedAt,
          updatedByUserId: recipes.updatedByUserId,
        })
        .from(repositories)
        .leftJoin(recipes, eq(recipes.repositoryId, repositories.id))
        .where(
          and(eq(repositories.id, repositoryId), eq(repositories.organizationId, organizationId)),
        )
        .pipe(Effect.orDie);
      if (repositoryRecipe === undefined) return yield* repositoryNotFound;
      if (repositoryRecipe.dockerfile === null || repositoryRecipe.sbxYaml === null) {
        return { ...STARTER_RECIPE, updatedAt: null, updatedByUserId: null };
      }
      return {
        dockerfile: repositoryRecipe.dockerfile,
        sbxYaml: repositoryRecipe.sbxYaml,
        updatedAt: repositoryRecipe.updatedAt,
        updatedByUserId: repositoryRecipe.updatedByUserId,
      };
    });

    /** Saves the recipe only when it has no issues; it replaces the one before. */
    const saveRecipe = Effect.fn("Repository.saveRecipe")(function* (
      organizationId: OrganizationId,
      userId: UserId,
      repositoryId: RepositoryId,
      recipeFiles: RecipeFiles,
    ) {
      const issues = checkRecipe(recipeFiles);
      if (issues.length > 0) {
        return yield* new RecipeInvalid({
          issues,
          message: "Fix the recipe's issues before saving it.",
        });
      }
      yield* get(organizationId, repositoryId);
      const [savedRecipe] = yield* database
        .insert(recipes)
        .values({ ...recipeFiles, organizationId, repositoryId, updatedByUserId: userId })
        .onConflictDoUpdate({
          target: recipes.repositoryId,
          set: {
            ...recipeFiles,
            updatedByUserId: userId,
            updatedAt: new Date(),
          },
        })
        .returning({
          dockerfile: recipes.dockerfile,
          sbxYaml: recipes.sbxYaml,
          updatedAt: recipes.updatedAt,
          updatedByUserId: recipes.updatedByUserId,
        })
        .pipe(Effect.orDie);
      if (savedRecipe === undefined) {
        return yield* Effect.die(new Error("Saving the recipe returned no row"));
      }
      return savedRecipe;
    });

    return {
      list,
      get,
      listBranches,
      countRepositories,
      add,
      changeConnection,
      changePreviewAccess,
      changePullRequestSandboxes,
      remove,
      recipe,
      saveRecipe,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Template.layer),
    Layer.provide(Connection.layer),
    Layer.provide(Image.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(PullRequestSandbox.layer),
    Layer.provide(GitHub.layer),
    Layer.provide(GitHubApp.layer),
    Layer.provide(BillingPlan.layer),
    Layer.provide(RepositoryVariable.layer),
    Layer.provide(Database.layer),
  );
}
