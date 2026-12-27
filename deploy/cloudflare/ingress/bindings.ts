/**
 * Every variable the server reads (`Config` in `apps/server/src`), the one list the Worker's
 * bindings, local development, the deployment (`alchemy.run.ts`) and `tools/env-checks` share.
 */
export const serverVariables = [
  "BETTER_AUTH_TRUSTED_ORIGINS",
  "BETTER_AUTH_URL",
  "SBX_API_URL",
  "SBX_GITHUB_APP_SLUG",
  "SBX_GITHUB_CLIENT_ID",
  "SBX_INFISICAL_ENVIRONMENT",
  "SBX_INFISICAL_PROJECT_ID",
  "SBX_INFISICAL_URL",
  "SBX_MAIL_FROM",
  "SBX_OUTBOX_MAX_ATTEMPTS",
  "SBX_OUTBOX_RETRY_BASE",
  "SBX_POLAR_ENVIRONMENT",
  "SBX_PORT",
  "SBX_PREVIEW_URL",
  "SBX_SIGN_UP_ALLOWLIST",
  "SBX_TUNNEL_ACCOUNT_ID",
  "SBX_TUNNEL_HOSTNAME_LIMIT",
  "SBX_TUNNEL_ZONE_ID",
] as const;

export const serverSecrets = [
  "BETTER_AUTH_SECRET",
  "RESEND_API_KEY",
  "SBX_CONTROLLERS_KEY",
  "SBX_DATABASE_URL",
  "SBX_GITHUB_CLIENT_SECRET",
  "SBX_GITHUB_PRIVATE_KEY",
  "SBX_GITHUB_WEBHOOK_SECRET",
  "SBX_INFISICAL_CLIENT_ID",
  "SBX_INFISICAL_CLIENT_SECRET",
  "SBX_POLAR_ACCESS_TOKEN",
  "SBX_POLAR_WEBHOOK_SECRET",
  "SBX_TUNNEL_API_TOKEN",
] as const;

export const serverBindings = [...serverVariables, ...serverSecrets];

export type ServerBinding = (typeof serverBindings)[number];

/**
 * The ones the server doesn't start without: no default, no feature that is off without them.
 * `tools/env-checks` fails when the server reads one with `Config.option`.
 * @public `tools/env-checks` reads this list from the source, not through an import.
 */
export const requiredServerBindings: ReadonlyArray<ServerBinding> = [
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "RESEND_API_KEY",
  "SBX_CONTROLLERS_KEY",
  "SBX_DATABASE_URL",
  "SBX_INFISICAL_CLIENT_ID",
  "SBX_INFISICAL_CLIENT_SECRET",
  "SBX_INFISICAL_ENVIRONMENT",
  "SBX_INFISICAL_PROJECT_ID",
  "SBX_INFISICAL_URL",
  "SBX_MAIL_FROM",
  "SBX_POLAR_ACCESS_TOKEN",
  "SBX_POLAR_WEBHOOK_SECRET",
];
