import {
  type AccountSettingDefinition,
  type AccountSettings,
  type KeyStatus,
  KeyStatuses,
  type OpenSetting,
  ProviderApiUrl,
} from "@sbx/contract";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { makeSettledCache } from "../cache/settledCache.ts";
import type { CallFailure } from "../external/calls.ts";
import type { SecretName, SecretPath } from "./fields.ts";
import { SecretStore } from "./SecretStore.ts";

/**
 * One key lifecycle for a connection's key and a service account's: check before saving, the row
 * before the key, a replacement marks the key unchecked first, and a cached client per record that
 * marks the key rejected when the provider or service says unauthorized.
 */

type CallError = {
  readonly failure: CallFailure;
  readonly message: string;
};

export type KeySecret = readonly [SecretPath, SecretName];

const KEY_CHECK_SKIPPED = "The key couldn't be checked";

/**
 * The first setting that is missing, unknown or not one of its choices, by the definitions of the
 * provider's or service's row, with what to tell the person; none when all are fine. One of
 * `openSettings` may be left out, and so must then be the settings that depend on it.
 */
export const invalidSettingOf = (
  accountSettingDefinitions: ReadonlyArray<AccountSettingDefinition>,
  accountSettings: AccountSettings,
  openSettings: Readonly<Record<string, OpenSetting>> = {},
) => {
  for (const name of Object.keys(accountSettings)) {
    if (!accountSettingDefinitions.some((definition) => definition.name === name)) {
      return { setting: name, message: `There is no setting named ${name}.` };
    }
  }
  for (const definition of accountSettingDefinitions) {
    const value = accountSettings[definition.name];
    const unset = value === undefined || value.trim() === "";
    if (unset && openSettings[definition.name] !== undefined) continue;
    if (unset) {
      if (definition.choices === "entered") {
        return { setting: definition.name, message: "Enter a public https:// address." };
      }
      return { setting: definition.name, message: `Choose the ${definition.label.toLowerCase()}.` };
    }
    if (definition.dependsOn !== undefined && !accountSettings[definition.dependsOn]?.trim()) {
      return {
        setting: definition.name,
        message: `Choose the ${definition.dependsOn} too, or leave out the ${definition.name}.`,
      };
    }
    if (definition.choices === "listed") continue;
    if ((definition.fixed ?? []).some((choice) => choice.value === value)) continue;
    if (definition.choices === "fixed" && definition.otherUrl !== true) {
      return { setting: definition.name, message: "Choose one of the listed values." };
    }
    // sbx sends the key there, so only a public https address, as for a self-hosted provider.
    if (!Schema.is(ProviderApiUrl)(value)) {
      if (definition.choices === "entered") {
        return { setting: definition.name, message: "Enter a public https:// address." };
      }
      return {
        setting: definition.name,
        message: "Choose a listed one, or enter a public https:// address.",
      };
    }
  }
  return undefined;
};

/**
 * Asked before a key is stored, so a key that is refused never replaces one that works. `refusalOf`
 * turns an answer that refuses the key (or a setting with it) into the caller's error; any other
 * failure saves the key unchecked.
 */
export const keyStatusBeforeSaving = Effect.fnUntraced(function* <E extends CallError, Refusal>(
  check: Effect.Effect<void, E>,
  refusalOf: (callError: E) => Refusal | undefined,
) {
  const keyCheck = yield* check.pipe(Effect.result);
  if (Result.isSuccess(keyCheck)) return KeyStatuses.Accepted;
  const refusal = refusalOf(keyCheck.failure);
  if (refusal !== undefined) return yield* Effect.fail(refusal);
  yield* Effect.logWarning(KEY_CHECK_SKIPPED, keyCheck.failure);
  return KeyStatuses.Unchecked;
});

/** Asks again whether the key is accepted; any answer but unauthorized fails as it is. */
export const keyStatusOf = <E extends CallError>(check: Effect.Effect<void, E>) =>
  check.pipe(
    Effect.as<KeyStatus>(KeyStatuses.Accepted),
    Effect.catchIf(
      (callError) => callError.failure === "unauthorized",
      () => Effect.succeed(KeyStatuses.Rejected),
    ),
  );

/** How long a record's client, which holds its key, is reused before both are read again. */
const CLIENT_CACHE_TTL = Duration.minutes(10);
const CLIENT_CACHE_CAPACITY = 1000;

/**
 * Clients per record, each built with its stored key. A client keeps the key it was built with, so
 * an unauthorized answer marks the key rejected only while that key is still the stored one.
 * Replacing a key or removing the record must invalidate its entry.
 */
export const makeKeyedClients = Effect.fnUntraced(function* <Id, Record, Client, E>(keyed: {
  readonly load: (id: Id) => Effect.Effect<Record, E>;
  readonly keySecretOf: (record: Record) => KeySecret;
  readonly missingKey: (record: Record) => E;
  readonly makeClient: (
    record: Record,
    apiKey: Redacted.Redacted,
    whenUnauthorized: Effect.Effect<void>,
  ) => Client;
  readonly recordRejectedKey: (record: Record) => Effect.Effect<void>;
}) {
  const secretStore = yield* SecretStore;
  return yield* makeSettledCache<Id, Client, E, never>(
    Effect.fnUntraced(function* (id: Id) {
      const loaded = yield* keyed.load(id);
      const keySecret = keyed.keySecretOf(loaded);
      const apiKey = yield* secretStore.get(...keySecret).pipe(Effect.orDie);
      if (Option.isNone(apiKey)) return yield* Effect.fail(keyed.missingKey(loaded));
      const whenUnauthorized = Effect.gen(function* () {
        const storedKey = yield* secretStore.get(...keySecret);
        if (Option.isNone(storedKey)) return;
        if (Redacted.value(storedKey.value) !== Redacted.value(apiKey.value)) return;
        yield* keyed.recordRejectedKey(loaded);
      }).pipe(
        Effect.catchCause((cause) => Effect.logError("Recording a rejected key failed", cause)),
      );
      return keyed.makeClient(loaded, apiKey.value, whenUnauthorized);
    }),
    {
      capacity: CLIENT_CACHE_CAPACITY,
      timeToLive: (exit) => {
        if (Exit.isSuccess(exit)) return CLIENT_CACHE_TTL;
        return Duration.zero;
      },
    },
  );
});

/** Keys shorter than this show no ending, since four characters would give away too much of them. */
const KEY_ENDING_MIN_LENGTH = 16;

/** A key's last four characters, kept beside its record so people can tell keys apart. */
export const keyEndingOf = (apiKey: Redacted.Redacted) => {
  const value = Redacted.value(apiKey);
  if (value.length < KEY_ENDING_MIN_LENGTH) return null;
  return value.slice(-4);
};

/**
 * Replaces a checked key: unchecked before the key changes, so an interrupted save never leaves the
 * old key's status, then the key, the cached client dropped, and the new key's status and ending.
 */
export const saveReplacedKey = Effect.fnUntraced(function* (replacement: {
  readonly secretStore: SecretStore["Service"];
  readonly keySecret: KeySecret;
  readonly apiKey: Redacted.Redacted;
  readonly keyStatus: KeyStatus;
  readonly recordKeyStatus: (keyStatus: KeyStatus) => Effect.Effect<void>;
  readonly recordSavedKey: (saved: {
    keyStatus: KeyStatus;
    keyEnding: string | null;
  }) => Effect.Effect<void>;
  readonly invalidateClient: Effect.Effect<void>;
}) {
  yield* replacement.recordKeyStatus(KeyStatuses.Unchecked);
  yield* replacement.secretStore
    .put(...replacement.keySecret, replacement.apiKey)
    .pipe(Effect.orDie);
  yield* replacement.invalidateClient;
  yield* replacement.recordSavedKey({
    keyStatus: replacement.keyStatus,
    keyEnding: keyEndingOf(replacement.apiKey),
  });
});
