import * as Schema from "effect/Schema";

/**
 * What sbx knows about a connection's or service account's API key: not checked yet (the provider
 * or service couldn't be reached when it was saved), accepted, or rejected by it.
 */
export const KeyStatuses = {
  Unchecked: "unchecked",
  Accepted: "accepted",
  Rejected: "rejected",
} as const;

export const KeyStatus = Schema.Literals(Object.values(KeyStatuses));
export type KeyStatus = typeof KeyStatus.Type;

/** An API key as a person enters it; what a copy button adds around it is trimmed. */
export const ApiKey = Schema.Trim.check(
  Schema.isNonEmpty({ message: "Paste the key here" }),
  Schema.isPattern(/^\S*$/u, { message: "Paste the API key, without spaces" }),
);

/** A key in several parts crosses the API as one key, its parts joined by this. */
export const KEY_PART_SEPARATOR = ":";

/** One part of a key in several parts: without spaces, and without the separator. */
export const ApiKeyPart = Schema.Trim.check(
  Schema.isNonEmpty({ message: "Paste it here" }),
  Schema.isPattern(/^[^\s:]*$/u, { message: "Paste it without spaces or colons" }),
);

/** What one key input holds: the whole key, or one part of a key in `partCount` parts. */
export const keyPartInput = (partCount: number) => {
  if (partCount > 1) return ApiKeyPart;
  return ApiKey;
};

/** The key the API takes, from what was pasted into each part's input. */
export const keyOfParts = (keyParts: ReadonlyArray<string>) =>
  keyParts.map((keyPart) => keyPart.trim()).join(KEY_PART_SEPARATOR);

/** Whether every part was pasted and is a valid part, so the key can be tried. */
export const keyPartsComplete = (keyParts: ReadonlyArray<string>) =>
  keyParts.every((keyPart) => Schema.is(keyPartInput(keyParts.length))(keyPart.trim()));

/** In a key of several parts every part but the last names the key (a client or token id). */
export const keyPartIsSecret = (index: number, partCount: number) => index === partCount - 1;

/**
 * What a connection or service account needs besides its key, by setting name (the project a
 * service makes resources in, the team a provider's token runs sandboxes in).
 */
export const AccountSettings = Schema.Record(Schema.String, Schema.String);
export type AccountSettings = typeof AccountSettings.Type;

export const SettingChoice = Schema.Struct({ value: Schema.String, label: Schema.String });
export type SettingChoice = typeof SettingChoice.Type;

/**
 * Where a setting's values come from: its own fixed list, the provider or service, asked with the
 * key, or the person, who enters a public https URL (a cluster of their own).
 */
export const SettingChoices = Schema.Literals(["fixed", "listed", "entered"]);
export type SettingChoices = typeof SettingChoices.Type;

/** One setting an account needs, as its `providers` or `services` row describes it. */
export const AccountSettingDefinition = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
  choices: SettingChoices,
  fixed: Schema.optionalKey(Schema.Array(SettingChoice)),
  /** A fixed setting that also takes an https URL of the person's own (a region not listed). */
  otherUrl: Schema.optionalKey(Schema.Boolean),
  /** A fixed setting the key reveals (the region a token works in). */
  detected: Schema.optionalKey(Schema.Boolean),
  /** A listed setting whose choices need this setting chosen first. */
  dependsOn: Schema.optionalKey(Schema.String),
});
export type AccountSettingDefinition = typeof AccountSettingDefinition.Type;

/** Whether any setting comes from the key, so the key is read before the settings are picked. */
export const readsKeyFirst = (definitions: ReadonlyArray<AccountSettingDefinition>) =>
  definitions.some(({ choices, detected }) => choices === "listed" || detected === true);
