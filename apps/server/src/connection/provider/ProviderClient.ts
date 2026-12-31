import {
  type AccountSettings,
  type SandboxSize,
  type OperationId,
  ProviderId,
  SandboxId,
  type SettingChoice,
} from "@sbx/contract";
import * as Data from "effect/Data";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import type * as Headers from "effect/http/Headers";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import type { ImageStep } from "./image.ts";
import type { ProviderError } from "./ProviderError.ts";
import type { CommandEnvValue } from "./shell.ts";

/**
 * Where a provider sandbox is, the same words for every provider. `starting` until it can be
 * used; `pausing` while a pause is still saving it; `failed` when the provider
 * says it is broken.
 */
export const ProviderSandboxStates = {
  Starting: "starting",
  Running: "running",
  Pausing: "pausing",
  Paused: "paused",
  Failed: "failed",
} as const;

export const ProviderSandboxState = Schema.Literals(Object.values(ProviderSandboxStates));
export type ProviderSandboxState = typeof ProviderSandboxState.Type;

/**
 * How far a provider sandbox that is still `starting` is: the provider's own word for where it is,
 * and how much of its files are copied in, for a provider that restores them after it boots. A
 * wait goes on while any of it changes, but none of it says that a start is done: a copy can end
 * short of 100 percent.
 */
export const StartingDetail = Schema.Struct({
  phase: Schema.String,
  copiedPercent: Schema.NullOr(Schema.Int),
  /** Known before the percentage is: the total comes once the provider has counted the files. */
  copiedFiles: Schema.optionalKey(Schema.Finite),
  totalFiles: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
});
export type StartingDetail = typeof StartingDetail.Type;

/** For a provider whose own states are all it says of a start: each new one shows that it moves. */
export const startingPhaseOf = (
  providerSandboxState: Option.Option<ProviderSandboxState>,
  phase: string,
): Option.Option<StartingDetail> => {
  if (!Option.contains(providerSandboxState, ProviderSandboxStates.Starting)) return Option.none();
  return Option.some({ phase, copiedPercent: null });
};

/** The label every provider sandbox carries, with its sandbox's id as the value. */
export const SANDBOX_LABEL = "sbx";

/** A `state()` state or `gone`; webhooks and `state()` go through one rule, so they can't disagree. */
export const ProviderSandboxObservations = { ...ProviderSandboxStates, Gone: "gone" } as const;

export const ProviderSandboxObservation = Schema.Literals(
  Object.values(ProviderSandboxObservations),
);
export type ProviderSandboxObservation = typeof ProviderSandboxObservation.Type;

/** `eventId` is the same on every delivery of an event, so a redelivery is stored once. */
export const ProviderSandboxEvent = Schema.Struct({
  eventId: Schema.String,
  sandboxId: SandboxId,
  externalId: Schema.String,
  state: ProviderSandboxObservation,
});
export type ProviderSandboxEvent = typeof ProviderSandboxEvent.Type;

/** `sandboxId` is null when the payload has no labels: sbx then finds the sandbox by external id. */
export type TranslatedProviderEvent = Omit<ProviderSandboxEvent, "sandboxId"> & {
  readonly sandboxId: SandboxId | null;
};

/** The provider signs the exact bytes of the body. */
export type WebhookDelivery = {
  readonly headers: Headers.Headers;
  readonly body: string;
  /** When it arrived, in epoch milliseconds, to refuse an old delivery sent again. */
  readonly receivedAt: number;
  readonly signingSecret: Redacted.Redacted;
};

/** Which check a delivery failed: only a failed signature points at the signing secret. */
export const DeliveryChecks = { Signature: "signature", Timestamp: "timestamp" } as const;

export const DeliveryCheck = Schema.Literals(Object.values(DeliveryChecks));
export type DeliveryCheck = typeof DeliveryCheck.Type;

/** A delivery whose signature, or signed timestamp, doesn't check out; sending it again won't help. */
export class ProviderEventRejected extends Schema.TaggedError<ProviderEventRejected>()(
  "ProviderEventRejected",
  { providerId: ProviderId, failedDeliveryCheck: DeliveryCheck, message: Schema.String },
) {}

export type ProviderWebhook = {
  readonly externalId: string;
  readonly url: string;
};

/**
 * A webhook is account-wide: a VM that isn't ours matches no sandbox and is dropped. Registering
 * isn't idempotent at any provider, so sbx finds what it registered by URL.
 */
export type ProviderWebhooks = {
  readonly readEvent: (
    delivery: WebhookDelivery,
  ) => Effect.Effect<Option.Option<TranslatedProviderEvent>, ProviderEventRejected>;
  readonly registration?: {
    /** The webhooks registered with this connection's key. */
    readonly list: Effect.Effect<ReadonlyArray<ProviderWebhook>, ProviderError>;
    /** Registers `url`, signed with `signingSecret`, and returns the webhook's id there. */
    readonly register: (input: {
      readonly url: string;
      readonly signingSecret: Redacted.Redacted;
    }) => Effect.Effect<string, ProviderError>;
    /** Removes a webhook; one that is already gone succeeds. */
    readonly unregister: (externalId: string) => Effect.Effect<void, ProviderError>;
  };
};

export type ProviderWebhookRegistration = NonNullable<ProviderWebhooks["registration"]>;

const RedactedString = Schema.Redacted(Schema.String);

/** The provider's origin for a port of a VM, and the headers and cookies that let sbx in. */
export const PortEndpoint = Schema.Struct({
  origin: RedactedString,
  headers: Schema.Record(Schema.String, RedactedString),
  cookies: Schema.Record(Schema.String, RedactedString),
});
export type PortEndpoint = typeof PortEndpoint.Type;

/**
 * What a port endpoint answered, enough to tell the provider's own answer from the app's: a
 * provider says nothing listens with a 502, whose body some providers word their own way.
 */
export const PortAnswer = Schema.Struct({ status: Schema.Int, body: Schema.String });
export type PortAnswer = typeof PortAnswer.Type;

/**
 * `isPortClosed` from the answers that say nothing listens: a status, and words of the body (any
 * case) when the app could answer that status too; none means the status alone says it.
 */
export const isPortClosedBy =
  (
    closedAnswers: ReadonlyArray<{
      readonly status: number;
      readonly bodyIncludes: ReadonlyArray<string>;
    }>,
  ) =>
  ({ status, body }: PortAnswer) =>
    closedAnswers.some(
      (closedAnswer) =>
        closedAnswer.status === status &&
        (closedAnswer.bodyIncludes.length === 0 ||
          closedAnswer.bodyIncludes.some((words) =>
            body.toLowerCase().includes(words.toLowerCase()),
          )),
    );

/**
 * What sbx needs from one provider to manage a sandbox's provider sandbox. Every call
 * takes plain ids, so a workflow can journal what it passed and got back. One provider client
 * per provider, in its own folder (`provider/<id>/`, listed in `makeProviderClient.ts`); `Connection` hands out the one
 * for a sandbox's connection.
 */
export type ProviderClient = {
  readonly providerId: ProviderId;
  /**
   * Succeeds when the provider accepts the key with the connection's settings: one list call that
   * asks for a single item. A setting it refuses fails with the setting named.
   */
  readonly checkKey: Effect.Effect<void, ProviderError>;
  /**
   * For a provider whose connection needs settings besides its key (its `connection_settings`),
   * used with a key not saved yet: `detect` reads what the key reveals, `settingChoices` lists a
   * "listed" setting's choices, given the settings picked so far.
   */
  readonly accountSettings?: {
    readonly detect: Effect.Effect<AccountSettings, ProviderError>;
    readonly settingChoices: (
      setting: string,
      accountSettings: AccountSettings,
    ) => Effect.Effect<ReadonlyArray<SettingChoice>, ProviderError>;
  };
  /**
   * Starts a provider sandbox for the sandbox and returns its id. It carries the sandbox's label,
   * so `destroyLeaks` can find it if its answer is lost. A retried create (same `operationId`)
   * finds the one the first started where the provider has a create key or a unique name; one
   * that has neither can start a second, which `destroyLeaks` removes. A later operation never
   * finds an earlier one's: that may be parked as a dead letter, to be destroyed. It starts from
   * `image`, a reference `buildImage` returned.
   * A provider that sizes sandboxes when it starts them gives it `size`; one whose images carry
   * their size (built with it) starts it at the image's.
   */
  readonly create: (input: {
    readonly sandboxId: SandboxId;
    readonly operationId: OperationId;
    readonly image: string;
    readonly size: SandboxSize;
  }) => Effect.Effect<string, ProviderError>;
  /** The provider sandbox's state, or none when it is gone. */
  readonly state: (
    externalId: string,
  ) => Effect.Effect<Option.Option<ProviderSandboxState>, ProviderError>;
  /** What the provider says of one that is `starting`; none when it says nothing, or it isn't. */
  readonly startingDetail?: (
    externalId: string,
  ) => Effect.Effect<Option.Option<StartingDetail>, ProviderError>;
  /**
   * Pauses the provider sandbox: its disk (and, where the provider can, its memory) is kept.
   * Pausing a paused one succeeds.
   */
  readonly pause: (externalId: string) => Effect.Effect<void, ProviderError>;
  /**
   * Brings a paused provider sandbox back and returns the id it runs under: its own, or a new
   * labelled one where the provider restores the pause into a new provider sandbox. Resuming again
   * with the same `operationId` after a lost answer returns the one the first resume started.
   */
  readonly resume: (input: {
    readonly externalId: string;
    readonly operationId: OperationId;
  }) => Effect.Effect<string, ProviderError>;
  /** Destroys the provider sandbox; one that is already gone succeeds. */
  readonly destroy: (externalId: string) => Effect.Effect<void, ProviderError>;
  /** Destroys every provider sandbox with the sandbox's label except `keep`. */
  readonly destroyLeaks: (input: {
    readonly sandboxId: SandboxId;
    readonly keep?: string;
  }) => Effect.Effect<void, ProviderError>;
  /**
   * Every VM at the provider with the `sbx` label: its id there (`externalId`) and the label's
   * value (`sandboxId`), the id of the sandbox it was made for, as a plain string, since another
   * install sharing the provider account may have made it.
   */
  readonly labelledSandboxes: Effect.Effect<
    ReadonlyArray<{ readonly sandboxId: string; readonly externalId: string }>,
    ProviderError
  >;
  readonly webhooks: Option.Option<ProviderWebhooks>;
  /**
   * Runs a command in a running provider sandbox with `bash -lc`, as the provider's login user
   * (`LOGIN_USERS`), and waits for it to end: every command sbx runs in a sandbox. The script, with
   * `env`, reaches the VM on stdin or in a file the command deletes, never in the provider's
   * arguments, and a deadline in the VM ends it if sbx goes away. Every secret env value and each of
   * `secrets` is redacted from `outputTail`. A command that exits non-zero succeeds with its exit
   * code: only the call failing is a `ProviderError`. A command still running after `timeout` fails
   * as a retryable `timeout`.
   */
  readonly exec: (input: {
    readonly externalId: string;
    readonly command: string;
    readonly cwd?: string | undefined;
    readonly env?: Readonly<Record<string, CommandEnvValue>>;
    /** Secrets inside other values (a token in a URL, outputs in a config), redacted all the same. */
    readonly secrets?: ReadonlyArray<Redacted.Redacted>;
    readonly timeout: Duration.Duration;
  }) => Effect.Effect<CommandResult, ProviderError>;
  /**
   * Builds an image from `from` and the steps, saved at the provider under `name`: a provider that
   * builds images builds it; one that can't replays the steps in a provider sandbox labelled with
   * the build, saves that, and destroys it. A failed build leaves nothing behind. A rebuild with
   * the same steps can answer the previous build's reference (a provider that reuses an identical
   * image), so the caller deletes a previous image only when its reference differs. `log` receives
   * what the build prints.
   * A step that fails is a `BuildFailed` result; only the provider failing is a `ProviderError`.
   */
  readonly buildImage: (input: {
    readonly buildId: string;
    readonly name: string;
    readonly from: ImageSource;
    readonly steps: ReadonlyArray<ImageStep>;
    /** The size of the sandboxes that start from it, where the provider fixes it in the image. */
    readonly size: SandboxSize;
    readonly log: (text: string) => Effect.Effect<void>;
  }) => Effect.Effect<ImageBuild, ProviderError>;
  /**
   * Removes what a build that gave up for good, or ended `BuildFailed`, left at the provider, by its
   * `buildId` and `name`. `buildImage` keeps a half-done build after a failed call so a retry can
   * resume it, and deletes a failed one only on a best-effort basis; this is how either goes.
   * Nothing left succeeds.
   */
  readonly discardBuild: (input: {
    readonly buildId: string;
    readonly name: string;
  }) => Effect.Effect<void, ProviderError>;
  /** Deletes a built image by the reference `buildImage` returned; one that is gone succeeds. */
  readonly deleteImage: (reference: string) => Effect.Effect<void, ProviderError>;
  /**
   * Where sbx reaches a port of a running provider sandbox over HTTP and WebSockets: a preview's
   * port, or websocat's for the SSH relay. Private: only requests carrying the endpoint's headers
   * and cookies get in.
   */
  readonly portEndpoint: (input: {
    readonly externalId: string;
    readonly port: number;
  }) => Effect.Effect<PortEndpoint, ProviderError>;
  /** Whether an endpoint's answer is the provider's own for a port nothing listens on. */
  readonly isPortClosed: (portAnswer: PortAnswer) => boolean;
  /**
   * Keeps a running VM from stopping on the provider's own clock while a preview is in use, for a
   * provider that counts only its own endpoint's traffic (resolving `portEndpoint` does it there).
   * It never resumes a paused VM.
   */
  readonly extendLifetime?: (externalId: string) => Effect.Effect<void, ProviderError>;
  /**
   * The provider's own ports in every VM (its agent, terminal, desktop): never a preview, since a
   * preview can be public and they answer whoever reaches them inside the VM.
   */
  readonly reservedPorts: ReadonlyArray<number>;
};

/**
 * What a build starts from: a public image (every base image and template starts from Ubuntu's),
 * or an image sbx built on the same connection, by the reference its build returned (a template's
 * refresh starts from the template).
 */
export type ImageSource = Data.TaggedEnum<{
  PublicImage: { readonly image: string };
  BuiltImage: { readonly reference: string };
}>;
export const ImageSource = Data.taggedEnum<ImageSource>();

/** How a build ended: the image's reference at the provider, or why a step failed. */
export const ImageBuild = Schema.TaggedUnion({
  Built: { reference: Schema.String },
  BuildFailed: { message: Schema.String },
});
export type ImageBuild = typeof ImageBuild.Type;

/** The label on a provider sandbox that replays a build's steps, with the build's id. */
export const BUILD_LABEL = "sbx-build";

/** How long a build may take before it counts as a retryable timeout. */
export const BUILD_TIMEOUT_MINUTES = 60;

/** How a command ended: its exit code and the last part of its output, stdout and stderr together. */
export const CommandResult = Schema.Struct({
  exitCode: Schema.Int,
  outputTail: Schema.String,
});
export type CommandResult = typeof CommandResult.Type;

/** How much of a command's output `exec` keeps, from its end. */
export const OUTPUT_TAIL_CHARACTERS = 4000;

/** The last `OUTPUT_TAIL_CHARACTERS` of a command's output. */
export const outputTailOf = (output: string) => output.slice(-OUTPUT_TAIL_CHARACTERS);
