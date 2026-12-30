import {
  type ConnectionId,
  ImageStatuses,
  NoConnection,
  type OrganizationId,
  type RepositoryId,
  RepositoryNotFound,
  STARTER_RECIPE,
  TemplateBuilding,
} from "@sbx/contract";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { Database } from "../database/Database.ts";
import { Image } from "../image/Image.ts";
import { images } from "../image/schema.ts";
import { recipes, repositories } from "./schema.ts";
import { templateBuildOf } from "./templateBuild.ts";

/** Each repository's template on the connection it runs on: built, rebuilt and read. */
export class Template extends Context.Service<Template>()("@sbx/server/repository/Template", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const image = yield* Image;

    /** The repository with its recipe, or the starter until one is saved. */
    const findRepository = Effect.fnUntraced(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
    ) {
      const [storedRepository] = yield* database
        .select({
          owner: repositories.owner,
          name: repositories.name,
          defaultBranch: repositories.defaultBranch,
          defaultBranchHead: repositories.defaultBranchHead,
          connectionId: repositories.connectionId,
          dockerfile: recipes.dockerfile,
          sbxYaml: recipes.sbxYaml,
        })
        .from(repositories)
        .leftJoin(recipes, eq(recipes.repositoryId, repositories.id))
        .where(
          and(eq(repositories.id, repositoryId), eq(repositories.organizationId, organizationId)),
        )
        .pipe(Effect.orDie);
      if (storedRepository === undefined)
        return yield* new RepositoryNotFound({ message: "There is no such repository." });
      return {
        ...storedRepository,
        recipeFiles: {
          dockerfile: storedRepository.dockerfile ?? STARTER_RECIPE.dockerfile,
          sbxYaml: storedRepository.sbxYaml ?? STARTER_RECIPE.sbxYaml,
        },
      };
    });

    /**
     * The repository's template on the connection; none before its first build there. One that is
     * built and up to date can be refreshed.
     */
    const templateOn = Effect.fnUntraced(function* (
      storedRepository: Effect.Success<ReturnType<typeof findRepository>>,
      repositoryId: RepositoryId,
      connectionId: ConnectionId,
    ) {
      const storedTemplate = yield* image.findImage(connectionId, repositoryId);
      if (Option.isNone(storedTemplate)) return null;
      const { fingerprint } = templateBuildOf(storedRepository, storedRepository.recipeFiles);
      const {
        status,
        startedAt,
        error,
        builtAt,
        builtCommit,
        reference,
        builtFingerprint,
        refresh,
      } = storedTemplate.value;
      const { defaultBranchHead } = storedRepository;
      const upToDate = builtFingerprint === fingerprint;
      const refreshable = upToDate && reference !== null && status !== ImageStatuses.Building;
      const refreshing = refresh && status === ImageStatuses.Building;
      // Unknown on either side is not behind: nothing says a newer commit exists.
      const behind =
        reference !== null &&
        builtCommit !== null &&
        defaultBranchHead !== null &&
        builtCommit !== defaultBranchHead;
      return {
        connectionId,
        status,
        startedAt,
        error,
        builtAt,
        builtCommit,
        defaultBranchHead,
        behind,
        upToDate,
        refreshable,
        refreshing,
      };
    });

    const templateOf = Effect.fn("Template.templateOf")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
    ) {
      const storedRepository = yield* findRepository(organizationId, repositoryId);
      if (storedRepository.connectionId === null) return null;
      return yield* templateOn(storedRepository, repositoryId, storedRepository.connectionId);
    });

    /**
     * Builds the repository's template, in full or, as a `refresh`, by running the fetch, `mise
     * install` and `prepare` on the template it has, where that is still up to date.
     */
    const buildTemplate = Effect.fn("Template.buildTemplate")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
      refresh: boolean,
    ) {
      const storedRepository = yield* findRepository(organizationId, repositoryId);
      const { connectionId } = storedRepository;
      if (connectionId === null) {
        return yield* new NoConnection({
          providerId: null,
          message: "The repository isn't connected yet. Choose the connection it runs on.",
        });
      }
      // A template that can't be refreshed, such as one that went out of date since, builds in full.
      const currentTemplate = yield* templateOn(storedRepository, repositoryId, connectionId);
      const refreshing = refresh && currentTemplate !== null && currentTemplate.refreshable;
      const started = yield* image.startBuild(
        organizationId,
        connectionId,
        repositoryId,
        refreshing,
      );
      if (!started) {
        return yield* new TemplateBuilding({
          connectionId,
          message: "sbx is building this repository's template already.",
        });
      }
      // The connection the build started on, even if the repository moved meanwhile.
      const templateDetails = yield* templateOn(storedRepository, repositoryId, connectionId);
      if (templateDetails === null) return yield* Effect.die("The template was just written.");
      return templateDetails;
    });

    /** Builds the repository's template on the connection, unless it has one there already. */
    const buildFirstTemplate = Effect.fn("Template.buildFirstTemplate")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
      connectionId: ConnectionId,
    ) {
      const storedTemplate = yield* image.findImage(connectionId, repositoryId);
      if (Option.isSome(storedTemplate)) return;
      yield* image.startBuild(organizationId, connectionId, repositoryId);
    });

    /**
     * Refreshes every template that is behind its default branch and can be refreshed; one whose
     * recipe changed waits for a person's rebuild, which may fail on the new recipe.
     */
    const refreshBehindTemplates = Effect.fn("Template.refreshBehindTemplates")(function* () {
      const behindCandidates = yield* database
        .select({ organizationId: repositories.organizationId, repositoryId: repositories.id })
        .from(repositories)
        .innerJoin(
          images,
          and(
            eq(images.repositoryId, repositories.id),
            eq(images.connectionId, repositories.connectionId),
          ),
        )
        .where(
          and(
            eq(images.status, ImageStatuses.Built),
            isNotNull(images.builtCommit),
            isNotNull(repositories.defaultBranchHead),
            ne(images.builtCommit, repositories.defaultBranchHead),
          ),
        )
        .pipe(Effect.orDie);
      yield* Effect.forEach(
        behindCandidates,
        Effect.fnUntraced(function* ({ organizationId, repositoryId }) {
          const templateDetails = yield* templateOf(organizationId, repositoryId);
          if (templateDetails === null || !templateDetails.behind || !templateDetails.refreshable) {
            return;
          }
          yield* buildTemplate(organizationId, repositoryId, true).pipe(
            Effect.tap(() =>
              Effect.logInfo("Refreshing a template behind its default branch", { repositoryId }),
            ),
            Effect.catchTags({
              // Built meanwhile, or the repository changed: the next night looks again.
              TemplateBuilding: () => Effect.void,
              NoConnection: () => Effect.void,
              RepositoryNotFound: () => Effect.void,
            }),
          );
        }),
        { concurrency: 4, discard: true },
      );
    });

    const templateLog = Effect.fn("Template.templateLog")(function* (
      organizationId: OrganizationId,
      repositoryId: RepositoryId,
    ) {
      const { connectionId } = yield* findRepository(organizationId, repositoryId);
      if (connectionId === null) return { log: "" };
      return { log: yield* image.logOf(connectionId, repositoryId) };
    });

    /** Locked (`for update`) until the transaction ends. */
    const lockRepositoriesOn = Effect.fn("Template.lockRepositoriesOn")(function* (
      connectionId: ConnectionId,
    ) {
      yield* database
        .select({ id: repositories.id })
        .from(repositories)
        .where(eq(repositories.connectionId, connectionId))
        .for("update")
        .pipe(Effect.orDie);
    });

    return {
      templateOf,
      buildTemplate,
      buildFirstTemplate,
      refreshBehindTemplates,
      templateLog,
      lockRepositoriesOn,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Database.layer),
    Layer.provide(Image.layer),
  );
}
