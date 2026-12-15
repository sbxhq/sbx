import * as Schema from "effect/Schema";

/** The sections of the settings dialog; the open one is the `settings` search parameter. */
export const SettingsSections = {
  Account: "account",
  Connections: "connections",
  Services: "services",
  CodingAgents: "coding-agents",
  Billing: "billing",
  DeadLetters: "dead-letters",
} as const;

export const SettingsSection = Schema.Literals(Object.values(SettingsSections));
export type SettingsSection = typeof SettingsSection.Type;

export const SettingsSearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    settings: Schema.optional(SettingsSection),
    /** Better Auth's code when linking GitHub from Settings → Account failed. */
    error: Schema.optional(Schema.String),
    /** Set by the payment provider's checkout when it sends the person back after paying. */
    checkout: Schema.optional(Schema.Literal("succeeded")),
  }),
);
