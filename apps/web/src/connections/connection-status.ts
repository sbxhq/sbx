import {
  ImageStatuses,
  type ConnectionDetails,
  KeyStatuses,
  type WebhookDetails,
  WebhookStatuses,
} from "@sbx/contract";

/** `problem` says what is wrong; null when nothing is. `outdated` works, but is behind. */
export interface ConnectionStatus {
  readonly label: string;
  readonly problem: string | null;
  readonly outdated?: boolean;
}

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

/** The worst of the key's and the webhook's states. */
export const connectionStatusOf = (
  connectionDetails: ConnectionDetails,
  webhookDetails: WebhookDetails | null,
): ConnectionStatus => {
  const { providerName } = connectionDetails;
  if (connectionDetails.keyStatus === KeyStatuses.Rejected) {
    return { label: "Key doesn't work", problem: `${providerName} refused this key.` };
  }
  if (connectionDetails.unavailableUntil !== null) {
    return { label: "Not responding", problem: `${providerName} isn't responding.` };
  }
  if (
    webhookDetails?.status === WebhookStatuses.NotRegistered ||
    (webhookDetails?.status === WebhookStatuses.Registered && webhookDetails.error !== null)
  ) {
    return {
      label: "Webhook failing",
      problem: webhookDetails.error ?? `${providerName}'s webhook isn't set up.`,
    };
  }
  const refusedDelivery = refusedDeliveryOf(webhookDetails);
  if (refusedDelivery !== null) {
    const refusedAt = refusedDelivery.refusedAt.toLocaleString(undefined, {
      dateStyle: "short",
      timeStyle: "medium",
    });
    return {
      label: "Webhook failing",
      problem: `sbx refused ${providerName}'s last event (${refusedAt}): ${refusedDelivery.refusal} Until one gets through, a pause, resume or create can take up to 3 minutes.`,
    };
  }
  if (connectionDetails.baseImageStatus === ImageStatuses.Failed) {
    return {
      label: "Image failed",
      problem: `sbx couldn't build its image on ${providerName}: ${connectionDetails.baseImageError ?? "no reason given"}.`,
    };
  }
  if (connectionDetails.baseImageBuiltAt === null) {
    if (connectionDetails.baseImageStatus === ImageStatuses.Building) {
      return { label: "Building image", problem: null };
    }
    if (connectionDetails.keyStatus === KeyStatuses.Accepted) {
      return {
        label: "No image",
        problem: `Build its image to start sandboxes on ${providerName}.`,
      };
    }
  }
  if (connectionDetails.baseImageBehind) {
    if (connectionDetails.baseImageStatus === ImageStatuses.Building) {
      return { label: "Updating image", problem: null, outdated: true };
    }
    return { label: "Image out of date", problem: null, outdated: true };
  }
  if (connectionDetails.keyStatus === KeyStatuses.Unchecked) {
    return { label: "Not checked", problem: null };
  }
  return { label: "Connected", problem: null };
};
