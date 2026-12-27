import type { OrganizationId, WebhookId } from "@sbx/contract";

import { organizationSecretPath, SecretName } from "../secret/fields.ts";

/** Where a webhook's signing secret is kept: its organization's folder, named after the webhook. */
export const signingSecretOf = (organizationId: OrganizationId, webhookId: WebhookId) =>
  [organizationSecretPath(organizationId), SecretName.make(webhookId)] as const;
