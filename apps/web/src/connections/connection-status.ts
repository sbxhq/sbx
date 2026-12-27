import {
  type ConnectionDetails,
  ImageStatuses,
  KeyStatuses,
  type WebhookDetails,
  WebhookStatuses,
} from "@sbx/contract";

/** What a connection's row says: a dot, a word in its state column, a line about it, and the fix. */
type ConnectionStatus = {
  readonly tone: "success" | "progress" | "warning" | "danger";
  readonly state: string;
  /** Only what needs attention; a healthy connection has none. */
  readonly detail: string | null;
  readonly fix: "replace-key" | "webhook" | "build" | "log" | null;
};

/** The last delivery, when sbx refused it and none got through since. */
export const refusedDeliveryOf = (webhookDetails: WebhookDetails | null) => {
  if (webhookDetails?.status !== WebhookStatuses.Registered) return null;
  const { lastRefusedAt, lastRefusal, lastRefusalCause, lastEventAt } = webhookDetails;
  if (lastRefusedAt === null) return null;
  if (lastEventAt !== null && lastEventAt >= lastRefusedAt) return null;
  return {
    refusedAt: lastRefusedAt,
    refusal: lastRefusal ?? "sbx recorded no reason.",
    refusalCause: lastRefusalCause,
  };
};

/** The worst of the key's, the webhook's and the base image's states. */
export const connectionStatusOf = (
  connectionDetails: ConnectionDetails,
  webhookDetails: WebhookDetails | null,
): ConnectionStatus => {
  const { providerName, baseImageBuiltAt, baseImageStatus } = connectionDetails;
  if (connectionDetails.keyStatus === KeyStatuses.Rejected) {
    return {
      tone: "danger",
      state: "Key refused",
      detail: "Key rejected. Its sandboxes can't start or stop.",
      fix: "replace-key",
    };
  }
  if (connectionDetails.unavailableUntil !== null) {
    return {
      tone: "warning",
      state: "Not responding",
      detail: `Trying again at ${connectionDetails.unavailableUntil.toLocaleTimeString()}.`,
      fix: null,
    };
  }
  if (
    webhookDetails?.status === WebhookStatuses.NotRegistered ||
    (webhookDetails?.status === WebhookStatuses.Registered && webhookDetails.error !== null)
  ) {
    return {
      tone: "warning",
      state: "Webhook failing",
      detail: webhookDetails.error ?? `${providerName}'s webhook isn't set up.`,
      fix: "webhook",
    };
  }
  const refusedDelivery = refusedDeliveryOf(webhookDetails);
  if (refusedDelivery !== null) {
    return {
      tone: "warning",
      state: "Webhook failing",
      detail: `sbx refused ${providerName}'s last event: ${refusedDelivery.refusal}`,
      fix: "webhook",
    };
  }
  if (baseImageStatus === ImageStatuses.Building) {
    if (baseImageBuiltAt === null) {
      return {
        tone: "progress",
        state: "Building",
        detail: "Building base image",
        fix: "log",
      };
    }
    return {
      tone: "progress",
      state: "Updating",
      detail: "Updating base image",
      fix: "log",
    };
  }
  if (baseImageStatus === ImageStatuses.Failed) {
    return {
      tone: "danger",
      state: "Build failed",
      detail: connectionDetails.baseImageError ?? "No reason given.",
      fix: "log",
    };
  }
  if (baseImageBuiltAt === null) {
    return {
      tone: "warning",
      state: "No image",
      detail: "No base image yet",
      fix: "build",
    };
  }
  return { tone: "success", state: "Ready", detail: null, fix: null };
};
