import * as Schema from "effect/Schema";
import { TypeID, typeid } from "typeid-js";

/** A TypeID: `<prefix>_` + a UUIDv7 in 26 lowercase base32 characters (time-sortable). */
export const newId = <const Prefix extends string>(prefix: Prefix) =>
  `${prefix}_${typeid(prefix).getSuffix()}` as const;

const prefixed = (prefix: string) =>
  Schema.String.pipe(
    Schema.check(Schema.isPattern(new RegExp(`^${prefix}_[0-7][0-9a-hjkmnp-tv-z]{25}$`, "u"))),
  );

export const OrganizationId = prefixed("organization").pipe(Schema.brand("OrganizationId"));
export type OrganizationId = typeof OrganizationId.Type;

export const UserId = prefixed("user").pipe(Schema.brand("UserId"));
export type UserId = typeof UserId.Type;

export const RepositoryId = prefixed("repository").pipe(Schema.brand("RepositoryId"));
export type RepositoryId = typeof RepositoryId.Type;

export const RecipeId = prefixed("recipe").pipe(Schema.brand("RecipeId"));
export type RecipeId = typeof RecipeId.Type;

export const SandboxId = prefixed("sandbox").pipe(Schema.brand("SandboxId"));
export type SandboxId = typeof SandboxId.Type;

export const InvitationId = prefixed("invitation").pipe(Schema.brand("InvitationId"));
export type InvitationId = typeof InvitationId.Type;

export const OperationId = prefixed("operation").pipe(Schema.brand("OperationId"));
export type OperationId = typeof OperationId.Type;

export const newOperationId = () => Schema.decodeSync(OperationId)(newId("operation"));

export const ConnectionId = prefixed("connection").pipe(Schema.brand("ConnectionId"));
export type ConnectionId = typeof ConnectionId.Type;

export const ImageId = prefixed("image").pipe(Schema.brand("ImageId"));
export type ImageId = typeof ImageId.Type;

export const DeadLetterId = prefixed("dead_letter").pipe(Schema.brand("DeadLetterId"));
export type DeadLetterId = typeof DeadLetterId.Type;

export const EventId = prefixed("event").pipe(Schema.brand("EventId"));
export type EventId = typeof EventId.Type;

export const WebhookId = prefixed("webhook").pipe(Schema.brand("WebhookId"));
export type WebhookId = typeof WebhookId.Type;

export const ServiceAccountId = prefixed("service_account").pipe(Schema.brand("ServiceAccountId"));
export type ServiceAccountId = typeof ServiceAccountId.Type;

export const ServiceResourceId = prefixed("service_resource").pipe(
  Schema.brand("ServiceResourceId"),
);
export type ServiceResourceId = typeof ServiceResourceId.Type;

export const RepositoryVariableId = prefixed("repository_variable").pipe(
  Schema.brand("RepositoryVariableId"),
);
export type RepositoryVariableId = typeof RepositoryVariableId.Type;

export const AgentAccountId = prefixed("agent_account").pipe(Schema.brand("AgentAccountId"));
export type AgentAccountId = typeof AgentAccountId.Type;

export const AgentSessionId = prefixed("agent_session").pipe(Schema.brand("AgentSessionId"));
export type AgentSessionId = typeof AgentSessionId.Type;

export const AgentLinkId = prefixed("agent_link").pipe(Schema.brand("AgentLinkId"));
export type AgentLinkId = typeof AgentLinkId.Type;

export const SubscriptionId = prefixed("subscription").pipe(Schema.brand("SubscriptionId"));
export type SubscriptionId = typeof SubscriptionId.Type;

export const JobId = prefixed("job").pipe(Schema.brand("JobId"));
export type JobId = typeof JobId.Type;

export const TunnelId = prefixed("tunnel").pipe(Schema.brand("TunnelId"));
export type TunnelId = typeof TunnelId.Type;

export const OrganizationDeletionId = prefixed("organization_deletion").pipe(
  Schema.brand("OrganizationDeletionId"),
);
export type OrganizationDeletionId = typeof OrganizationDeletionId.Type;

/** The UUID inside a TypeID, for an outside API that takes only UUIDs as its request ids. */
export const uuidOf = (id: string) =>
  Array.from(TypeID.fromString(id).toUUIDBytes(), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .replace(/^(.{8})(.{4})(.{4})(.{4})/u, "$1-$2-$3-$4-");
