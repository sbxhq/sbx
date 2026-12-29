import {
  type ConnectionId,
  ImageId,
  ImageStatuses,
  newId,
  newOperationId,
  type OperationId,
  type OrganizationId,
  type RepositoryId,
} from "@sbx/contract";
import { and, eq, isNull } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { ProviderClient } from "../connection/provider/ProviderClient.ts";
import { Database } from "../database/Database.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { ImageOperation, ImageOperationJob } from "./ImageOperation.ts";
import { images } from "./schema.ts";

// Allow an hour per build plus three retries before letting another build take over.
const BUILD_STUCK_AFTER = Duration.hours(5);

const decodeImageId = Schema.decodeSync(ImageId);

/** The connection's base image without a repository; that repository's template with one. */
const imageOn = (connectionId: ConnectionId, repositoryId: RepositoryId | null) => {
  if (repositoryId === null) {
    return and(eq(images.connectionId, connectionId), isNull(images.repositoryId));
  }
  return and(eq(images.connectionId, connectionId), eq(images.repositoryId, repositoryId));
};

/** The images sbx builds on a connection's provider: started, read, and deleted there. */
export class Image extends Context.Service<Image>()("@sbx/server/image/Image", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const outbox = yield* Outbox;

    /** The image's row; none before its first build. */
    const findImage = (connectionId: ConnectionId, repositoryId: RepositoryId | null) =>
      database
        .select()
        .from(images)
        .where(imageOn(connectionId, repositoryId))
        .pipe(
          Effect.orDie,
          Effect.map(([storedImage]) => Option.fromNullishOr(storedImage)),
        );

    /**
     * Marks the image `building` under a new operation and starts its workflow, in one
     * transaction; false while another build of it runs. A `refresh` of a template runs the
     * fetch, `mise install` and `prepare` on it, while it is still up to date.
     */
    const startBuild = Effect.fnUntraced(function* (
      organizationId: OrganizationId,
      connectionId: ConnectionId,
      repositoryId: RepositoryId | null,
      refresh = false,
    ) {
      const operationId = newOperationId();
      return yield* Effect.gen(function* () {
        const [storedImage] = yield* database
          .select({ id: images.id, status: images.status, startedAt: images.startedAt })
          .from(images)
          .where(imageOn(connectionId, repositoryId))
          .for("update")
          .pipe(Effect.orDie);
        const now = yield* DateTime.now;
        const building = {
          status: ImageStatuses.Building,
          operationId,
          refresh,
          startedAt: DateTime.toDateUtc(now),
          error: null,
          log: "",
        };
        let imageId = decodeImageId(newId("image"));
        if (storedImage === undefined) {
          // A first build started at the same moment inserted it first: that one builds.
          const insertedImages = yield* database
            .insert(images)
            .values({ id: imageId, organizationId, connectionId, repositoryId, ...building })
            .onConflictDoNothing()
            .returning({ id: images.id })
            .pipe(Effect.orDie);
          if (insertedImages.length === 0) return false;
        } else {
          if (
            storedImage.status === ImageStatuses.Building &&
            DateTime.toEpochMillis(now) - storedImage.startedAt.getTime() <
              Duration.toMillis(BUILD_STUCK_AFTER)
          ) {
            return false;
          }
          imageId = storedImage.id;
          yield* database
            .update(images)
            .set(building)
            .where(eq(images.id, imageId))
            .pipe(Effect.orDie);
        }
        yield* outbox.enqueue(ImageOperationJob, {
          queue: `image:${imageId}`,
          deduplicationKey: operationId,
          organizationId,
          payload: ImageOperation.make({ imageId, operationId }),
        });
        return true;
      }).pipe(outbox.withTransaction, Effect.orDie);
    });

    /**
     * Ends a build as failed, with why, while it is still the image's: sandboxes keep starting from
     * the previous image, and the build can be started again.
     */
    const recordFailed = Effect.fn("Image.recordFailed")(function* (
      imageId: ImageId,
      operationId: OperationId,
      message: string,
    ) {
      yield* database
        .update(images)
        .set({ status: ImageStatuses.Failed, error: message, operationId: null })
        .where(and(eq(images.id, imageId), eq(images.operationId, operationId)))
        .pipe(Effect.orDie);
    });

    /** The image sandboxes start from; none before its first build. */
    const referenceOf = (connectionId: ConnectionId, repositoryId: RepositoryId | null) =>
      findImage(connectionId, repositoryId).pipe(
        Effect.map(Option.flatMapNullishOr((storedImage) => storedImage.reference)),
      );

    /** The last part of what the image's latest build printed. */
    const logOf = (connectionId: ConnectionId, repositoryId: RepositoryId | null) =>
      findImage(connectionId, repositoryId).pipe(
        Effect.map((storedImage) =>
          Option.match(storedImage, { onNone: () => "", onSome: ({ log }) => log }),
        ),
      );

    /**
     * Deletes an image at the provider unless an image row still records it: a provider can
     * answer two builds the same image.
     */
    const deleteImageUnlessRecorded = Effect.fnUntraced(function* (
      providerClient: ProviderClient,
      reference: string,
    ) {
      const [recordingImage] = yield* database
        .select({ id: images.id })
        .from(images)
        .where(eq(images.reference, reference))
        .limit(1)
        .pipe(Effect.orDie);
      if (recordingImage !== undefined) return;
      yield* providerClient.deleteImage(reference).pipe(Effect.ignore);
    });

    /** Locked (`for update`) until the transaction ends, so no build records a newer one. */
    const lockTemplatesOf = Effect.fn("Image.lockTemplatesOf")(function* (
      repositoryId: RepositoryId,
    ) {
      return yield* database
        .select({ connectionId: images.connectionId, reference: images.reference })
        .from(images)
        .where(eq(images.repositoryId, repositoryId))
        .for("update")
        .pipe(Effect.orDie);
    });

    /** Its base image and its repositories' templates, locked until the transaction ends. */
    const lockImagesOn = Effect.fn("Image.lockImagesOn")(function* (connectionId: ConnectionId) {
      return yield* database
        .select({ reference: images.reference })
        .from(images)
        .where(eq(images.connectionId, connectionId))
        .for("update")
        .pipe(Effect.orDie);
    });

    return {
      findImage,
      startBuild,
      recordFailed,
      referenceOf,
      logOf,
      deleteImageUnlessRecorded,
      lockTemplatesOf,
      lockImagesOn,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Database.layer),
    Layer.provide(Outbox.layer),
  );
}
