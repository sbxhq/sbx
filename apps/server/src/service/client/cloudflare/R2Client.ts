import * as R2 from "@distilled.cloud/cloudflare/r2";
import { type ServiceResourceId, Services } from "@sbx/contract";
import * as Crypto from "node:crypto";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import {
  type ServiceClient,
  ResourceStatusAtService,
  type ServiceLocation,
} from "../ServiceClient.ts";
import { ServiceError } from "../ServiceError.ts";
import {
  type CloudflareSettings,
  cloudflareAccount,
  isNamedBySbx,
  resourceNameOf,
} from "./cloudflareAccount.ts";

const R2Location = Schema.Struct({ accountId: Schema.String, bucket: Schema.String });
type R2Location = typeof R2Location.Type;

/** The permission group that reads and writes a bucket's objects, scoped to one bucket. */
const BUCKET_WRITE_PERMISSION = "Workers R2 Storage Bucket Item Write";
const OBJECT_PAGE_SIZE = 1000;
const DELETE_CONCURRENCY = 10;

const locationOf = (operation: string, serviceLocation: ServiceLocation) =>
  Schema.decodeUnknownEffect(R2Location)(serviceLocation).pipe(
    Effect.mapError(() =>
      ServiceError.refused(
        Services.R2,
        operation,
        "The resource's recorded location isn't an R2 bucket.",
      ),
    ),
  );

/**
 * A bucket per sandbox in the account, with S3 credentials that reach that bucket alone: R2's S3
 * access key is an API token's id, and its secret the SHA-256 of the token's value.
 */
export const R2Client = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ServiceClient<typeof Services.R2, CloudflareSettings, R2Location> => {
  const {
    asServiceCall,
    settingsOf,
    detect,
    settingChoices,
    checkTokens,
    rotateToken,
    deleteTokensNamed,
  } = cloudflareAccount(Services.R2, configuration);

  const bucketExists = (operation: string, { accountId, bucket }: R2Location) =>
    R2.getBucket({ accountId, bucketName: bucket }).pipe(
      Effect.as(true),
      Effect.catchTag("NoSuchBucket", () => Effect.succeed(false)),
      asServiceCall(operation),
    );

  const check = (cloudflareSettings: CloudflareSettings) =>
    R2.listBuckets({ accountId: cloudflareSettings.account, perPage: 1 }).pipe(
      asServiceCall("check"),
      Effect.andThen(checkTokens("check", cloudflareSettings)),
    );

  const find = Effect.fnUntraced(function* (
    { account }: CloudflareSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const location = { accountId: account, bucket: resourceNameOf(serviceResourceId) };
    if (yield* bucketExists("find", location)) return Option.some(location);
    return Option.none();
  });

  const create = Effect.fnUntraced(function* (
    { account }: CloudflareSettings,
    serviceResourceId: ServiceResourceId,
  ) {
    const bucket = resourceNameOf(serviceResourceId);
    yield* R2.createBucket({ accountId: account, name: bucket }).pipe(
      Effect.catchTag("BucketAlreadyExists", () => Effect.void),
      asServiceCall("create", CREATE_TIMEOUT),
    );
    return { accountId: account, bucket };
  });

  const status = Effect.fnUntraced(function* (r2Location: R2Location) {
    if (yield* bucketExists("status", r2Location)) return ResourceStatusAtService.Ready();
    return ResourceStatusAtService.Gone();
  });

  const credentials = Effect.fnUntraced(function* ({ accountId, bucket }: R2Location) {
    const token = yield* rotateToken(
      accountId,
      bucket,
      BUCKET_WRITE_PERMISSION,
      `com.cloudflare.edge.r2.bucket.${accountId}_default_${bucket}`,
    );
    return {
      endpoint: Redacted.make(`https://${accountId}.r2.cloudflarestorage.com`),
      bucket: Redacted.make(bucket),
      region: Redacted.make("auto"),
      accessKeyId: Redacted.make(token.id),
      secretAccessKey: Redacted.make(
        Crypto.createHash("sha256").update(Redacted.value(token.value)).digest("hex"),
      ),
    };
  });

  /** A bucket is deleted only once it is empty, so its objects go first. */
  const deleteBucket = Effect.fnUntraced(function* (r2Location: R2Location) {
    const { accountId, bucket } = r2Location;
    if (!isNamedBySbx(bucket)) {
      return yield* ServiceError.refused(
        Services.R2,
        "delete",
        `sbx didn't make the bucket ${bucket}, so it doesn't delete it.`,
      );
    }
    yield* deleteTokensNamed("delete", accountId, bucket);
    if (!(yield* bucketExists("delete", r2Location))) return;
    for (;;) {
      const { result: objects } = yield* R2.listObjects({
        accountId,
        bucketName: bucket,
        perPage: OBJECT_PAGE_SIZE,
      }).pipe(
        Effect.catchTag("NoSuchBucket", () => Effect.succeed({ result: [] })),
        asServiceCall("delete"),
      );
      if (objects.length === 0) break;
      yield* Effect.forEach(
        objects.flatMap(({ key }) => Option.toArray(Option.fromNullishOr(key))),
        (objectName) =>
          R2.deleteObject({ accountId, bucketName: bucket, objectName }).pipe(
            Effect.catchTags({ NoSuchKey: () => Effect.void, NoSuchBucket: () => Effect.void }),
            asServiceCall("delete"),
          ),
        { concurrency: DELETE_CONCURRENCY, discard: true },
      );
    }
    yield* R2.deleteBucket({ accountId, bucketName: bucket }).pipe(
      Effect.catchTag("NoSuchBucket", () => Effect.void),
      asServiceCall("delete"),
    );
  });

  return {
    serviceId: Services.R2,
    settingsOf,
    locationOf,
    check,
    detect,
    settingChoices,
    find,
    create,
    status,
    credentials,
    delete: deleteBucket,
  };
};
