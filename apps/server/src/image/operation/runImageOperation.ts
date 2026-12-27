import { STARTER_RECIPE } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ImageBuild, ImageSource } from "../../connection/provider/ProviderClient.ts";
import type { GitAuthorization } from "../../github/gitAccess.ts";
import { baseImageBuild, refreshStepsOf, templateBuildOf } from "../../repository/templateBuild.ts";
import type { ImageOperation, TargetImage } from "../ImageOperation.ts";
import { type ImageBuildInput, ImageOperationSteps } from "./ImageOperationSteps.ts";

/**
 * What an image is built from, with the fingerprint that says whether it is still what this code
 * builds: sbx's base at the default size for a connection's base image (the sandboxes of a
 * repository without a template start from it), or a template's recipe and repository on top of it. A
 * refresh of a template that is still the recipe's starts from the template and runs only the
 * refresh steps.
 */
const imageBuildOf = (
  targetImage: TargetImage,
  buildName: string,
): ImageBuildInput & { readonly fingerprint: string } => {
  const { repository, previousReference } = targetImage;
  if (repository === null) return baseImageBuild;
  // A repository whose recipe was never saved builds from the starter.
  const recipeFiles = {
    dockerfile: repository.dockerfile ?? STARTER_RECIPE.dockerfile,
    sbxYaml: repository.sbxYaml ?? STARTER_RECIPE.sbxYaml,
  };
  const templateBuild = templateBuildOf(repository, recipeFiles);
  if (
    targetImage.refresh === true &&
    previousReference !== null &&
    targetImage.previousFingerprint === templateBuild.fingerprint
  ) {
    return {
      ...templateBuild,
      from: ImageSource.BuiltImage({ reference: previousReference }),
      stepsWith: (gitAuthorization: GitAuthorization | null) =>
        refreshStepsOf(repository, recipeFiles, buildName, gitAuthorization),
    };
  }
  return templateBuild;
};

/**
 * The `ImageOperation` workflow's body: build the image, record it, then delete the one used
 * before. A rebuild with the same steps can answer the same reference, which stays. A build that
 * gives up or fails is discarded at the provider; one nothing records any more is deleted.
 */
export const runImageOperation = Effect.fn("ImageOperation")(function* ({
  imageId,
  operationId,
}: typeof ImageOperation.Type) {
  const imageOperationSteps = yield* ImageOperationSteps;
  const target = yield* imageOperationSteps.readImageOperation(imageId, operationId);
  // None once a newer build of the image replaced this one, or the image is gone.
  if (Option.isNone(target)) return;
  const targetImage = target.value;
  const steps = imageOperationSteps.stepsFor(targetImage, operationId);
  const { fingerprint, ...imageBuildInput } = imageBuildOf(targetImage, operationId);

  const buildImage = Effect.fnUntraced(function* () {
    const builtCommit = yield* steps.readDefaultBranchHead();
    const imageBuild = yield* steps
      .buildImage(imageBuildInput)
      .pipe(Effect.tapError(() => steps.discardBuild().pipe(Effect.ignore)));
    if (ImageBuild.guards.BuildFailed(imageBuild)) {
      // The provider's own cleanup of a failed build is best effort; this one is retried.
      yield* steps.discardBuild().pipe(Effect.ignore);
      return yield* steps.recordFailed(imageBuild.message);
    }
    const recorded = yield* steps.recordBuilt(imageBuild.reference, fingerprint, builtCommit);
    if (!recorded) return yield* steps.deleteUnrecordedImage(imageBuild.reference);
    const { previousReference } = targetImage;
    if (previousReference === null || previousReference === imageBuild.reference) return;
    // A previous image that can't be deleted stays at the provider; the new one is in use.
    yield* steps.deletePreviousImage().pipe(Effect.ignore);
  });

  return yield* buildImage().pipe(
    Effect.catchTag("ProviderError", (error) => steps.recordFailed(error.message)),
  );
});
