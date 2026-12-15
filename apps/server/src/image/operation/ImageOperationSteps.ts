import { type ImageId, ImageStatuses, type OperationId, type SandboxSize } from "@sbx/contract";
import { and, eq, sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { Connection } from "../../connection/Connection.ts";
import type { ImageStep } from "../../connection/provider/image.ts";
import {
  BUILD_TIMEOUT_MINUTES,
  ImageBuild,
  type ImageSource,
  type ProviderClient,
} from "../../connection/provider/ProviderClient.ts";
import { Database } from "../../database/Database.ts";
import {
  ANONYMOUS_ACCESS,
  type GitAuthorization,
  refusalNoteOf,
  type RepositoryAccess,
  type RepositoryOnGitHub,
  withoutCredentials,
} from "../../github/gitAccess.ts";
import { GitHubApp } from "../../github/GitHubApp.ts";
import { RepositorySync } from "../../repository/RepositorySync.ts";
import { recipes, repositories } from "../../repository/schema.ts";
import { asProviderStep, asStep } from "../../workflow/steps.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { Image } from "../Image.ts";
import { TargetImage, type TargetRepository } from "../ImageOperation.ts";
import { images, type StoredImage } from "../schema.ts";

/** What an image is built from; the steps take the build's token, which only the build step has. */
export interface ImageBuildInput {
  readonly from: ImageSource;
  readonly stepsWith: (gitAuthorization: GitAuthorization | null) => ReadonlyArray<ImageStep>;
  readonly size: SandboxSize;
}

const repositoryOnGitHubOf = (targetRepository: TargetRepository): RepositoryOnGitHub => ({
  owner: targetRepository.owner,
  name: targetRepository.name,
  githubId: targetRepository.githubId ?? null,
  githubInstallationId: targetRepository.githubInstallationId ?? null,
});

/** How much of a build's output the image keeps, from its end. */
const LOG_CHARACTERS = 8000;

/** A TypeID's random part: what names a provider's image after its connection and the build. */
const suffixOf = (typeId: string) => typeId.slice(typeId.lastIndexOf("_") + 1);

/** A late build must not overwrite a newer one. Lock the image row and check the operation id. */
export class ImageOperationSteps extends Context.Service<ImageOperationSteps>()(
  "@sbx/server/image/operation/ImageOperationSteps",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const connection = yield* Connection;
      const image = yield* Image;
      const githubApp = yield* GitHubApp;
      const repositorySync = yield* RepositorySync;
      const outbox = yield* Outbox;

      /**
       * The image, with a template's repository and recipe, while `operationId` is its build; none
       * once a newer build replaced it.
       */
      const readImageOperation = Effect.fnUntraced(
        function* (imageId: ImageId, operationId: OperationId) {
          const [storedImage] = yield* database
            .select({
              id: images.id,
              organizationId: images.organizationId,
              connectionId: images.connectionId,
              previousReference: images.reference,
              previousFingerprint: images.builtFingerprint,
              refresh: images.refresh,
              repositoryId: repositories.id,
              owner: repositories.owner,
              name: repositories.name,
              defaultBranch: repositories.defaultBranch,
              githubId: repositories.githubId,
              githubInstallationId: repositories.githubInstallationId,
              dockerfile: recipes.dockerfile,
              sbxYaml: recipes.sbxYaml,
            })
            .from(images)
            .leftJoin(repositories, eq(repositories.id, images.repositoryId))
            .leftJoin(recipes, eq(recipes.repositoryId, images.repositoryId))
            .where(and(eq(images.id, imageId), eq(images.operationId, operationId)))
            .pipe(Effect.orDie);
          if (storedImage === undefined) return Option.none<TargetImage>();
          const { repositoryId, owner, name, defaultBranch, githubId, githubInstallationId } =
            storedImage;
          const targetImage: TargetImage = { ...storedImage, repository: null };
          if (repositoryId === null || owner === null || name === null || defaultBranch === null) {
            return Option.some(targetImage);
          }
          return Option.some<TargetImage>({
            ...targetImage,
            repository: {
              id: repositoryId,
              owner,
              name,
              defaultBranch,
              githubId,
              githubInstallationId,
              dockerfile: storedImage.dockerfile,
              sbxYaml: storedImage.sbxYaml,
            },
          });
        },
        asStep("ReadImageOperation", Schema.Option(TargetImage)),
      );

      /** Writes `fields` and ends the build, while it is still the image's. */
      const finishOperation = Effect.fnUntraced(
        function* (imageId: ImageId, operationId: OperationId, fields: Partial<StoredImage>) {
          const [heldImage] = yield* database
            .select({ id: images.id })
            .from(images)
            .where(and(eq(images.id, imageId), eq(images.operationId, operationId)))
            .for("update");
          if (heldImage === undefined) return false;
          yield* database
            .update(images)
            .set({ ...fields, operationId: null })
            .where(eq(images.id, imageId));
          return true;
        },
        outbox.withTransaction,
        Effect.orDie,
      );

      /** The steps of one build of `targetImage`. */
      const stepsFor = (targetImage: TargetImage, operationId: OperationId) => {
        const { id: imageId, connectionId, previousReference, repository } = targetImage;

        const connectionClient = () => connection.clientFor(connectionId);
        // Named after what it is for, so the provider's list says whose image each one is.
        let imageName = `sbx-base-${suffixOf(connectionId)}`;
        if (repository !== null) imageName = `sbx-repo-${suffixOf(repository.id)}`;

        /** Adds what the build printed to the image's log, while the build is still its own. */
        const appendLog = (text: string) => {
          if (text === "") return Effect.void;
          return database
            .update(images)
            .set({ log: sql`right(${images.log} || ${text}, ${LOG_CHARACTERS})` })
            .where(and(eq(images.id, imageId), eq(images.operationId, operationId)))
            .pipe(Effect.asVoid, Effect.orDie);
        };

        /** Builds as the repository's installation where it has one, never journaling the token. */
        const buildWith = (
          providerClient: ProviderClient,
          imageBuildInput: ImageBuildInput,
          buildRepositoryAccess: RepositoryAccess,
        ) => {
          const log = (text: string) =>
            appendLog(withoutCredentials(text, buildRepositoryAccess.authorization));
          return Effect.gen(function* () {
            yield* log(refusalNoteOf(buildRepositoryAccess));
            const imageBuilt = yield* providerClient.buildImage({
              buildId: suffixOf(operationId),
              name: imageName,
              from: imageBuildInput.from,
              steps: imageBuildInput.stepsWith(buildRepositoryAccess.authorization),
              size: imageBuildInput.size,
              log,
            });
            // A provider's failure may quote the step, and it is journaled and recorded.
            if (imageBuilt._tag === "Built") return imageBuilt;
            const failedBuild: ImageBuild = {
              _tag: "BuildFailed",
              message: withoutCredentials(imageBuilt.message, buildRepositoryAccess.authorization),
            };
            return failedBuild;
          });
        };

        const buildImage = (imageBuildInput: ImageBuildInput) =>
          Effect.gen(function* () {
            const lookup = yield* connectionClient().pipe(Effect.result);
            if (Result.isFailure(lookup)) {
              const failure: ImageBuild = { _tag: "BuildFailed", message: lookup.failure.message };
              return failure;
            }
            const providerClient = lookup.success;
            if (repository === null)
              return yield* buildWith(providerClient, imageBuildInput, ANONYMOUS_ACCESS);
            return yield* githubApp.withBuildAccess(
              repositoryOnGitHubOf(repository),
              (buildRepositoryAccess) =>
                buildWith(providerClient, imageBuildInput, buildRepositoryAccess),
            );
          }).pipe(asProviderStep("BuildImage", ImageBuild, undefined, BUILD_TIMEOUT_MINUTES));

        /**
         * A template's default branch's newest commit, read before the build checks it out, so the
         * build has that one or a newer one; also the repository's head from then on. None for a
         * base image, or when GitHub doesn't answer: the template is then never behind.
         */
        const readDefaultBranchHead = Effect.fnUntraced(
          function* () {
            if (repository === null) return null;
            const head = yield* githubApp
              .branchHead(repositoryOnGitHubOf(repository), repository.defaultBranch)
              .pipe(
                Effect.catchTag("GitHubError", (error) =>
                  Effect.logWarning("Reading a template's default branch failed", {
                    repositoryId: repository.id,
                    message: error.message,
                  }).pipe(Effect.as(null)),
                ),
              );
            if (head === null) return null;
            yield* repositorySync.recordReadHead(repository.id, repository.defaultBranch, head);
            return head;
          },
          asStep("ReadDefaultBranchHead", Schema.NullOr(Schema.String)),
        );

        /**
         * Records the image sandboxes start from now, with the fingerprint of what it was built from
         * and a template's commit; whether the build was still the image's.
         */
        const recordBuilt = (
          reference: string,
          builtFingerprint: string,
          builtCommit: string | null,
        ) =>
          DateTime.now.pipe(
            Effect.flatMap((now) =>
              finishOperation(imageId, operationId, {
                status: ImageStatuses.Built,
                reference,
                builtAt: DateTime.toDateUtc(now),
                builtFingerprint,
                builtCommit,
                error: null,
              }),
            ),
            asStep("RecordImageBuilt", Schema.Boolean),
          );

        /** The image used before this build, once nothing starts from it. */
        const deletePreviousImage = Effect.fnUntraced(
          function* () {
            if (previousReference === null) return;
            const previousClient = yield* connectionClient().pipe(Effect.option);
            if (Option.isSome(previousClient))
              yield* image.deleteImageUnlessRecorded(previousClient.value, previousReference);
          },
          asStep("DeletePreviousImage", Schema.Void),
        );

        /** What a build that gave up, or failed, left at the provider (a retried build resumes it). */
        const discardBuild = () =>
          connectionClient().pipe(
            Effect.option,
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.void,
                onSome: (providerClient) =>
                  providerClient.discardBuild({ buildId: suffixOf(operationId), name: imageName }),
              }),
            ),
            asProviderStep("DiscardImageBuild", Schema.Void),
          );

        /**
         * The image a build made once its row no longer records it (removed, or rebuilt since):
         * nothing would delete it otherwise. The image used before, or one another row records,
         * stays.
         */
        const deleteUnrecordedImage = Effect.fnUntraced(
          function* (reference: string) {
            if (reference === previousReference) return;
            const providerClient = yield* connectionClient().pipe(Effect.orDie);
            yield* image.deleteImageUnlessRecorded(providerClient, reference);
          },
          asStep("DeleteUnrecordedImage", Schema.Void),
        );

        /** Records why the build failed; sandboxes keep starting from the previous image. */
        const recordFailed = (message: string) =>
          finishOperation(imageId, operationId, {
            status: ImageStatuses.Failed,
            error: message,
          }).pipe(Effect.asVoid, asStep("RecordImageFailed", Schema.Void));

        return {
          readDefaultBranchHead,
          buildImage,
          discardBuild,
          recordBuilt,
          deleteUnrecordedImage,
          deletePreviousImage,
          recordFailed,
        };
      };

      return { readImageOperation, stepsFor };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make).pipe(
    Layer.provide(Connection.layer),
    Layer.provide(Image.layer),
    Layer.provide(GitHubApp.layer),
    Layer.provide(RepositorySync.layer),
    Layer.provide(Database.layer),
    Layer.provide(Outbox.layer),
  );
}
