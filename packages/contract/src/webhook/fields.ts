import * as Schema from "effect/Schema";

/**
 * How a provider's webhook gets to sbx: sbx registers it through the provider's API (`automatic`),
 * the operator registers it once and pastes its signing secret into sbx (`manual`), or the provider
 * sends none and sbx reads the VM's state instead (`unsupported`).
 */
export const WebhookSetups = {
  Automatic: "automatic",
  Manual: "manual",
  Unsupported: "unsupported",
} as const;

export const WebhookSetup = Schema.Literals(Object.values(WebhookSetups));
export type WebhookSetup = typeof WebhookSetup.Type;

/**
 * Where a webhook is: `registered` once sbx holds its signing secret and can check its events,
 * `not_registered` when sbx's registration failed (`error` says why). `registering` and
 * `removing` while a workflow does that at the provider.
 */
export const WebhookStatuses = {
  NotRegistered: "not_registered",
  Registering: "registering",
  Registered: "registered",
  Removing: "removing",
} as const;

export const WebhookStatus = Schema.Literals(Object.values(WebhookStatuses));
export type WebhookStatus = typeof WebhookStatus.Type;

/**
 * What fixes a refused delivery: a new signing secret (the signature didn't match, or sbx holds
 * none), the connection (sbx couldn't build its client), or nothing in sbx (the delivery itself,
 * too old or unreadable).
 */
export const WebhookRefusalCauses = {
  SigningSecret: "signing_secret",
  Connection: "connection",
  Delivery: "delivery",
} as const;

export const WebhookRefusalCause = Schema.Literals(Object.values(WebhookRefusalCauses));
export type WebhookRefusalCause = typeof WebhookRefusalCause.Type;

/** A webhook's signing secret as a person pastes it from the provider. */
export const WebhookSigningSecret = Schema.String.check(
  Schema.isPattern(/^\S{16,}$/u, { message: "Paste the whole signing secret, without spaces" }),
);
