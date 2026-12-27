import { type WebhookDetails, WebhookStatuses } from "@sbx/contract";

import { runApi } from "../shared/run-api.ts";

const WEBHOOK_REMOVAL_PATIENCE_MS = 3 * 60 * 1000;

/** Waits until a webhook sbx is removing is gone, or says why it couldn't be removed. */
const awaitWebhookRemoved = async (webhookId: WebhookDetails["id"], giveUpAt: number) => {
  if (Date.now() >= giveUpAt) {
    throw new Error("Instant updates are still turning off. Try again in a moment.");
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const organizationWebhooks = await runApi((client) => client.webhook.listWebhooks());
  const removing = organizationWebhooks.find((webhook) => webhook.id === webhookId);
  if (removing === undefined) return;
  if (removing.status !== WebhookStatuses.Removing) {
    throw new Error(removing.error ?? "Instant updates couldn't be turned off.");
  }
  await awaitWebhookRemoved(webhookId, giveUpAt);
};

export const removeWebhookAndWait = async (webhookId: WebhookDetails["id"]) => {
  await runApi((client) => client.webhook.removeWebhook({ params: { webhookId } }));
  await awaitWebhookRemoved(webhookId, Date.now() + WEBHOOK_REMOVAL_PATIENCE_MS);
};
