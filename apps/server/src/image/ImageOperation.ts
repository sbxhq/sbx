import { ConnectionId, ImageId, OperationId, OrganizationId, RepositoryId } from "@sbx/contract";
import * as Schema from "effect/Schema";

import { OutboxJob } from "../outbox/OutboxJob.ts";

/** Builds an image; the operation id makes asking twice run once. */
export const ImageOperation = Schema.Struct({ imageId: ImageId, operationId: OperationId });

/** A template's repository and its saved recipe (none until one is saved). */
export const TargetRepository = Schema.Struct({
  id: RepositoryId,
  owner: Schema.String,
  name: Schema.String,
  defaultBranch: Schema.String,
  /** Optional so an operation journaled before they existed replays (cloning anonymously). */
  githubId: Schema.optional(Schema.NullOr(Schema.Int)),
  githubInstallationId: Schema.optional(Schema.NullOr(Schema.Int)),
  dockerfile: Schema.NullOr(Schema.String),
  sbxYaml: Schema.NullOr(Schema.String),
});
export type TargetRepository = typeof TargetRepository.Type;

/**
 * What the workflow's steps need of the image, read once at its start and journaled: a base image
 * has no repository.
 */
export const TargetImage = Schema.Struct({
  id: ImageId,
  organizationId: OrganizationId,
  connectionId: ConnectionId,
  previousReference: Schema.NullOr(Schema.String),
  /** The recipe fingerprint `previousReference` was built with; a refresh keeps it. */
  previousFingerprint: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** A refresh of a template: from it, only the fetch, `mise install` and `prepare`. */
  refresh: Schema.optionalKey(Schema.Boolean),
  repository: Schema.NullOr(TargetRepository),
});
export type TargetImage = typeof TargetImage.Type;

export const ImageOperationJob = OutboxJob("ImageOperation", ImageOperation);
