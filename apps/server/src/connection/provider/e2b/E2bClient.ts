import * as Crypto from "node:crypto";

import * as Category from "@distilled.cloud/core/category";
import * as E2b from "@distilled.cloud/e2b";
import * as Process from "@distilled.cloud/e2b/process";
import * as Sandboxes from "@distilled.cloud/e2b/sandboxes";
import * as Templates from "@distilled.cloud/e2b/templates";
import * as Webhooks from "@distilled.cloud/e2b/webhooks";
import { SANDBOX_SIZES, SANDBOX_USER, Providers, SandboxId, WebhookSetups } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Headers from "effect/http/Headers";
import * as HttpClient from "effect/http/HttpClient";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { CREATE_TIMEOUT, type CallGuards } from "../../../external/calls.ts";
import { providerCalls } from "../ProviderError.ts";
import { ENV_PROFILE_FILE, envProfileCommand, ImageStep } from "../image.ts";
import {
  ProviderSandboxObservations,
  BUILD_TIMEOUT_MINUTES,
  ImageBuild,
  ImageSource,
  outputTailOf,
  type ProviderSandboxState,
  ProviderSandboxStates,
  type ProviderClient,
  isPortClosedBy,
  type DeliveryCheck,
  DeliveryChecks,
  ProviderEventRejected,
  type WebhookDelivery,
  SANDBOX_LABEL,
} from "../ProviderClient.ts";
import { sameSignature } from "../signatures.ts";

/** sbx registers E2B's webhook itself, through E2B's API, choosing its signing secret. */
export const E2B_WEBHOOK_SETUP = WebhookSetups.Automatic;

/** The lifecycle events sbx subscribes to. */
const E2bEventType = Schema.Literals([
  "sandbox.lifecycle.paused",
  "sandbox.lifecycle.resumed",
  "sandbox.lifecycle.killed",
]);

/** Each event, decoded to what it says about the sandbox. */
const E2bEvent = E2bEventType.transform([
  ProviderSandboxObservations.Paused,
  ProviderSandboxObservations.Running,
  ProviderSandboxObservations.Gone,
]);
import { cleanupCommand, commandArguments, commandScript } from "../shell.ts";

/** How often a build looks whether E2B has finished it. */
const BUILD_POLL = Duration.seconds(2);

/** How long a failed build waits for its template's delete before leaving it to `discardBuild`. */
const CLEANUP_TIMEOUT = Duration.minutes(1);

const templateNameOf = (name: string, buildId: string) => `${name}-${buildId}`;

/**
 * Our image steps as E2B's build steps; `RUN` names the user it runs as. E2B gives an `ENV` to the
 * template's start command, not to the commands envd runs, so it is also written where login
 * shells read it.
 */
const e2bStepsOf = ImageStep.match({
  Run: (run): ReadonlyArray<Templates.TemplateStep> => [
    { type: "RUN", args: [run.command, run.user] },
  ],
  // The profile line first: it expands the value against the environment before this ENV,
  // as the ENV itself does; after it, `pre:$FOO` would expand twice.
  Env: (env): ReadonlyArray<Templates.TemplateStep> => [
    {
      type: "RUN",
      args: [`${envProfileCommand(env.name, env.value)} >> ${ENV_PROFILE_FILE}`, "root"],
    },
    { type: "ENV", args: [env.name, env.value] },
  ],
  Workdir: (workdir): ReadonlyArray<Templates.TemplateStep> => [
    { type: "WORKDIR", args: [workdir.path] },
  ],
});

/**
 * What envd did wrong. A refusal of the sandbox's envd token is one: it says nothing about the
 * connection's API key, so it must not read as `unauthorized` and mark the key rejected.
 */
class EnvdFailure extends Schema.TaggedError<EnvdFailure>()("EnvdFailure", {
  message: Schema.String,
}) {}

/**
 * Addresses envd's calls to one sandbox, with the envd token reading the sandbox returned, under
 * its domain or, when it names none, the connection's. E2B Cloud names none and its default is
 * right; a self-hosted E2B (a connection with an API URL) needs its own.
 */
const inSandbox =
  (sandbox: Sandboxes.SandboxDetail, domain: string) =>
  <A, E, R>(envdCall: Effect.Effect<A, E, R>) =>
    envdCall.pipe(
      provideConnection(sandbox, domain),
      Effect.catchIf(Category.isAuthError, (refusal) =>
        Effect.fail(
          new EnvdFailure({ message: `envd refused the sandbox's token: ${String(refusal)}` }),
        ),
      ),
    );

const provideConnection = (sandbox: Sandboxes.SandboxDetail, domain: string) => {
  const envdToken = sandbox.envdAccessToken;
  const connection: { sandboxId: string; accessToken?: Redacted.Redacted; domain: string } = {
    sandboxId: sandbox.sandboxID,
    domain,
  };
  if (Redacted.isRedacted(envdToken)) connection.accessToken = envdToken;
  else if (typeof envdToken === "string") connection.accessToken = Redacted.make(envdToken);
  if (typeof sandbox.domain === "string") connection.domain = sandbox.domain;
  // E2B's SDK takes only a checked connection, and refuses one it can't address.
  return <A, E, R>(envdCall: Effect.Effect<A, E, R>) =>
    envdCall.pipe(Effect.provideServiceEffect(E2b.SandboxConnection, E2b.check(connection)));
};

const TRAFFIC_TOKEN_HEADER = "e2b-traffic-access-token";

/**
 * E2B's proxy answers a port nothing listens on with a 502 that says so: JSON ("port is not open")
 * or, to a browser, a page ("Port closed").
 */
const isE2bPortClosed = isPortClosedBy([
  { status: 502, bodyIncludes: ["port is not open", "Port closed"] },
]);

/** envd's port: its own token guards it, and the traffic token doesn't. */
const ENVD_PORT = 49_983;

/**
 * How long an E2B sandbox runs before E2B pauses it (`autoPause`), in seconds, from its start or
 * resume. A plan caps it, and E2B refuses more ("Timeout cannot be greater than 1 hours"), so this
 * is the longest every plan allows; sbx pauses a sandbox unused for its TTL before it.
 */
const LIFETIME_SECONDS = 60 * 60;

/** E2B's states, in our words. A new E2B state fails to compile here. */
const E2B_STATES: { readonly [E2bState in Sandboxes.SandboxState]: ProviderSandboxState } = {
  running: ProviderSandboxStates.Running,
  paused: ProviderSandboxStates.Paused,
};

/** E2B's webhook payload, version 2. */
const E2bWebhookPayload = Schema.Struct({
  id: Schema.String,
  type: E2bEvent,
  timestamp: Schema.String,
  sandbox_id: Schema.String,
  event_data: Schema.NullishOr(
    Schema.Struct({
      sandbox_metadata: Schema.NullishOr(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
});
const decodeE2bWebhookPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(E2bWebhookPayload),
);

const isSandboxId = Schema.is(SandboxId);

/**
 * E2B signs the event, not the delivery: its timestamp is when the event happened, and a retry
 * carries the same one. An older event is refused, generously enough for E2B's retries.
 */
const OLDEST_EVENT = Duration.hours(1);

/** E2B's signature: SHA-256 over the secret followed by the raw body, base64 without padding. */
const e2bSignatureOf = (signingSecret: Redacted.Redacted, body: string) =>
  Crypto.createHash("sha256")
    .update(Redacted.value(signingSecret) + body)
    .digest("base64")
    .replace(/=+$/u, "");

const rejected = (failedDeliveryCheck: DeliveryCheck, message: string) =>
  new ProviderEventRejected({ providerId: Providers.E2b, failedDeliveryCheck, message });

const readE2bEvent = Effect.fnUntraced(function* (webhookDelivery: WebhookDelivery) {
  const signature = Headers.get(webhookDelivery.headers, "e2b-signature");
  if (Option.isNone(signature))
    return yield* rejected(DeliveryChecks.Signature, "The delivery has no e2b-signature header.");
  if (
    !sameSignature(
      signature.value,
      e2bSignatureOf(webhookDelivery.signingSecret, webhookDelivery.body),
    )
  ) {
    return yield* rejected(
      DeliveryChecks.Signature,
      "The e2b-signature doesn't match the webhook's signing secret.",
    );
  }
  const payload = decodeE2bWebhookPayload(webhookDelivery.body);
  if (Option.isNone(payload)) return Option.none();
  const happenedAt = Date.parse(payload.value.timestamp);
  if (
    !Number.isFinite(happenedAt) ||
    webhookDelivery.receivedAt - happenedAt > Duration.toMillis(OLDEST_EVENT)
  ) {
    return yield* rejected(DeliveryChecks.Timestamp, "The event is too old to accept.");
  }
  const label = payload.value.event_data?.sandbox_metadata?.[SANDBOX_LABEL];
  let sandboxId: SandboxId | null = null;
  if (isSandboxId(label)) sandboxId = label;
  return Option.some({
    eventId: payload.value.id,
    sandboxId,
    externalId: payload.value.sandbox_id,
    state: payload.value.type,
  });
});

/** Whether a template build ended `Built`, the one ending that keeps its template. */
const keepsTemplate = (exit: Exit.Exit<ImageBuild, unknown>) =>
  Exit.isSuccess(exit) && ImageBuild.guards.Built(exit.value);

/**
 * E2B as a provider, through distilled's E2B client. The same code serves E2B Cloud and
 * a self-hosted E2B: only the API's address differs. E2B has no create key, so a create
 * retried after a lost answer can start a second sandbox; `destroyLeaks` removes it.
 */
export const E2bClient = (configuration: {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}): ProviderClient => {
  // E2B's API answers at `https://api.<domain>`, and its sandboxes are addressed under the domain.
  let domain = E2b.DEFAULT_DOMAIN;
  if (configuration.apiUrl !== null)
    domain = new URL(configuration.apiUrl).host.replace(/^api\./u, "");
  const credentials = Effect.succeed({
    apiKey: configuration.apiKey,
    apiBaseUrl: configuration.apiUrl ?? E2b.apiBaseUrlFor(domain),
    domain,
  });
  const asProviderCall = providerCalls(
    Providers.E2b,
    Context.make(E2b.Credentials, credentials).pipe(
      Context.add(HttpClient.HttpClient, configuration.httpClient),
    ),
    configuration.callGuards,
  );

  const destroy = (externalId: string) =>
    Sandboxes.deleteSandbox({ sandboxID: externalId }).pipe(
      Effect.asVoid,
      Effect.catchTag("NotFound", () => Effect.void),
      asProviderCall("destroy"),
    );

  return {
    providerId: Providers.E2b,

    webhooks: Option.some({
      readEvent: readE2bEvent,
      registration: {
        list: Webhooks.listWebhooks({}).pipe(
          Effect.map((registered) =>
            registered.map((webhook) => ({ externalId: webhook.id, url: webhook.url })),
          ),
          asProviderCall("listWebhooks"),
        ),
        register: ({ url, signingSecret }) =>
          Webhooks.createWebhook({
            name: "sbx",
            url,
            enabled: true,
            events: [...E2bEventType.literals],
            signatureSecret: signingSecret,
          }).pipe(
            Effect.map((webhook) => webhook.id),
            asProviderCall("registerWebhook"),
          ),
        unregister: (externalId) =>
          Webhooks.deleteWebhook({ webhookID: externalId }).pipe(
            Effect.asVoid,
            Effect.catchTag("NotFound", () => Effect.void),
            asProviderCall("unregisterWebhook"),
          ),
      },
    }),

    create: ({ sandboxId, image }) =>
      Sandboxes.createSandbox({
        templateID: image,
        timeout: LIFETIME_SECONDS,
        autoPause: true,
        metadata: { [SANDBOX_LABEL]: sandboxId },
        // Its ports then answer only with the VM's traffic token, which only sbx holds.
        network: { allowPublicTraffic: false },
      }).pipe(
        Effect.map((sandbox) => sandbox.sandboxID),
        asProviderCall("create", CREATE_TIMEOUT),
      ),

    state: (externalId) =>
      Sandboxes.getSandbox({ sandboxID: externalId }).pipe(
        Effect.map((sandbox) => Option.some(E2B_STATES[sandbox.state])),
        Effect.catchTag("NotFound", () => Effect.succeedNone),
        asProviderCall("state"),
      ),

    // E2B answers a pause of a paused sandbox with a conflict ("already paused"). A conflict
    // counts as done only when E2B then reports the sandbox paused; any other stays a failure.
    pause: (externalId) =>
      Sandboxes.pauseSandbox({ sandboxID: externalId }).pipe(
        Effect.asVoid,
        Effect.catchTag("Conflict", (conflict) =>
          Sandboxes.getSandbox({ sandboxID: externalId }).pipe(
            Effect.flatMap((sandbox) => {
              if (E2B_STATES[sandbox.state] === ProviderSandboxStates.Paused) return Effect.void;
              return Effect.fail(conflict);
            }),
          ),
        ),
        asProviderCall("pause"),
      ),
    // Connecting resumes a paused sandbox and leaves a running one running.
    resume: ({ externalId }) =>
      Sandboxes.connectSandbox({ sandboxID: externalId, timeout: LIFETIME_SECONDS }).pipe(
        Effect.as(externalId),
        asProviderCall("resume"),
      ),

    destroy,

    // E2B hands out a VM's traffic token only when it is created or connected. Connecting a running
    // VM also pushes its lifetime back.
    portEndpoint: ({ externalId, port }) =>
      Sandboxes.connectSandbox({ sandboxID: externalId, timeout: LIFETIME_SECONDS }).pipe(
        Effect.map((sandbox) => {
          const headers: Record<string, Redacted.Redacted> = {};
          const trafficToken = sandbox.trafficAccessToken;
          if (Redacted.isRedacted(trafficToken)) headers[TRAFFIC_TOKEN_HEADER] = trafficToken;
          else if (typeof trafficToken === "string") {
            headers[TRAFFIC_TOKEN_HEADER] = Redacted.make(trafficToken);
          }
          const sandboxDomain = sandbox.domain ?? domain;
          const origin = Redacted.make(`https://${port}-${externalId}.${sandboxDomain}`);
          return { origin, headers, cookies: {} };
        }),
        asProviderCall("portEndpoint"),
      ),

    isPortClosed: isE2bPortClosed,

    // Previews through a tunnel never resolve `portEndpoint`, which pushed it back. Setting the
    // timeout, unlike connecting, never resumes a VM that paused meanwhile.
    extendLifetime: (externalId) =>
      Sandboxes.setSandboxTimeout({ sandboxID: externalId, timeout: LIFETIME_SECONDS }).pipe(
        Effect.asVoid,
        asProviderCall("extendLifetime"),
      ),

    reservedPorts: [ENVD_PORT],

    checkKey: Sandboxes.listSandboxes({ limit: 1 }).pipe(Effect.asVoid, asProviderCall("checkKey")),

    labelledSandboxes: Sandboxes.listSandboxes.items({ state: ["running", "paused"] }).pipe(
      Stream.runCollect,
      asProviderCall("list"),
      Effect.map((listed) =>
        listed.flatMap((sandbox) => {
          const sandboxId = sandbox.metadata?.[SANDBOX_LABEL];
          if (sandboxId === undefined) return [];
          return [{ sandboxId, externalId: sandbox.sandboxID }];
        }),
      ),
    ),

    // envd, the daemon in every E2B sandbox, runs the command and streams its output; the
    // sandbox's envd token comes from reading the sandbox. envd lists a process's arguments, so
    // the script goes in on stdin, once envd says the process started.
    exec: ({ externalId, command, cwd, env, timeout }) =>
      Sandboxes.getSandbox({ sandboxID: externalId }).pipe(
        Effect.flatMap((sandbox) => {
          const script = commandScript({ command, cwd, env });
          const [cmd = "", ...args] = commandArguments(script, timeout);
          const tag = Crypto.randomUUID();
          return Process.startProcess({ tag, stdin: true, process: { cmd, args } }).pipe(
            Stream.tap((event) => {
              if (!Predicate.isTagged(event, "Start")) return Effect.void;
              return Process.sendProcessInput({
                process: { pid: event.pid },
                input: { stdin: Buffer.from(script).toString("base64") },
              });
            }),
            Stream.runFold(
              // The script folds stderr into stdout; one decoder per command keeps a character
              // split between two chunks whole.
              () => ({ output: "", exitCode: Option.none<number>(), decoder: new TextDecoder() }),
              (commandRun, event) =>
                Match.value(event).pipe(
                  Match.tag("Stdout", "Stderr", "Pty", (output) => ({
                    ...commandRun,
                    output: outputTailOf(
                      commandRun.output + commandRun.decoder.decode(output.data, { stream: true }),
                    ),
                  })),
                  Match.tag("End", (end) => ({
                    ...commandRun,
                    exitCode: Option.some(end.exitCode),
                  })),
                  Match.tag("Start", "KeepAlive", () => commandRun),
                  Match.exhaustive,
                ),
            ),
            Effect.flatMap(({ output, exitCode, decoder }) => {
              if (Option.isNone(exitCode)) {
                return Effect.fail(
                  new EnvdFailure({ message: "envd's stream ended before the command did." }),
                );
              }
              return Effect.succeed({
                exitCode: exitCode.value,
                outputTail: outputTailOf(output + decoder.decode()),
              });
            }),
            // Ending envd's stream leaves the process running.
            Effect.onInterrupt(() =>
              cleanupCommand(
                Process.sendProcessSignal({ process: { tag }, signal: "SIGNAL_SIGTERM" }),
              ),
            ),
            inSandbox(sandbox, domain),
          );
        }),
        asProviderCall("exec", timeout),
      ),

    // E2B builds the image itself, one template per build, so a failed build can be deleted
    // without touching the one that works.
    // A template carries its size; a sandbox starts at its template's.
    buildImage: ({ buildId, name, from, steps, size, log }) => {
      const templateRequest: Templates.CreateTemplateRequest = {
        name: templateNameOf(name, buildId),
      };
      templateRequest.cpuCount = SANDBOX_SIZES[size].cpu;
      templateRequest.memoryMB = SANDBOX_SIZES[size].memoryMegabytes;
      // Only a build that ends `Built` keeps its template: a failed step, a failed call or the
      // deadline deletes it, so none is left holding quota. The create stays interruptible, and the
      // delete has its own minute, so the deadline overruns by that minute at most; a template
      // either leaves behind (a create whose answer was lost included) is `discardBuild`'s, by name.
      return Effect.acquireUseRelease(
        Effect.interruptible(Templates.createTemplate(templateRequest)),
        Effect.fnUntraced(function* ({ templateID, buildID }) {
          yield* log(`E2B template ${templateID}, build ${buildID}\n`);
          yield* Templates.startTemplateBuild({
            templateID,
            buildID,
            ...ImageSource.$match(from, {
              PublicImage: ({ image }) => ({ fromImage: image }),
              BuiltImage: ({ reference }) => ({ fromTemplate: reference }),
            }),
            // Sandboxes started from it run commands as the sandbox user, like on every provider.
            steps: [...steps.flatMap(e2bStepsOf), { type: "USER", args: [SANDBOX_USER] }],
          });
          let logsOffset = 0;
          while (true) {
            const buildInfo = yield* Templates.getTemplateBuildStatus({
              templateID,
              buildID,
              logsOffset,
            });
            logsOffset += buildInfo.logEntries.length;
            if (buildInfo.logEntries.length > 0) {
              yield* log(`${buildInfo.logEntries.map((entry) => entry.message).join("\n")}\n`);
            }
            if (buildInfo.status === "ready") {
              return ImageBuild.cases.Built.make({ reference: templateID });
            }
            if (buildInfo.status === "error") {
              return ImageBuild.cases.BuildFailed.make({
                message: buildInfo.reason?.message ?? "E2B's build failed.",
              });
            }
            yield* Effect.sleep(BUILD_POLL);
          }
        }),
        ({ templateID }, exit) => {
          if (keepsTemplate(exit)) return Effect.void;
          return Templates.deleteTemplate({ templateID }).pipe(
            Effect.interruptible,
            Effect.timeout(CLEANUP_TIMEOUT),
            Effect.ignore,
          );
        },
      ).pipe(asProviderCall("buildImage", Duration.minutes(BUILD_TIMEOUT_MINUTES)));
    },

    // What a build's own cleanup couldn't delete, found by the name the build gave its template.
    discardBuild: ({ buildId, name }) =>
      Templates.getTemplateByAlias({ alias: templateNameOf(name, buildId) }).pipe(
        Effect.flatMap(({ templateID }) => Templates.deleteTemplate({ templateID })),
        Effect.asVoid,
        Effect.catchTag("NotFound", () => Effect.void),
        asProviderCall("discardBuild"),
      ),

    deleteImage: (reference) =>
      Templates.deleteTemplate({ templateID: reference }).pipe(
        Effect.asVoid,
        Effect.catchTag("NotFound", () => Effect.void),
        asProviderCall("deleteImage"),
      ),

    destroyLeaks: ({ sandboxId, keep }) =>
      Sandboxes.listSandboxes
        .items({
          metadata: `${SANDBOX_LABEL}=${encodeURIComponent(sandboxId)}`,
          state: ["running", "paused"],
        })
        .pipe(
          Stream.filter((sandbox) => sandbox.sandboxID !== keep),
          Stream.runCollect,
          asProviderCall("list"),
          Effect.flatMap((leaks) =>
            Effect.forEach(leaks, (leak) => destroy(leak.sandboxID), { discard: true }),
          ),
        ),
  };
};
