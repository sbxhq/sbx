import type { ProviderId } from "@sbx/contract";
import { makeProviderClient } from "@sbx/server/connection/provider/makeProviderClient";
import type { CommandEnvValue } from "@sbx/server/connection/provider/shell";
import * as Cause from "effect/Cause";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { FAKE_PROVIDERS, type FakeOptions } from "./fake-providers.ts";

/** One request as the provider saw it, without the script it carried for the VM. */
export type SeenRequest = {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
};

export type ExecRun = {
  readonly requests: ReadonlyArray<SeenRequest>;
  /** What `exec` answered, or how it failed. */
  readonly answer:
    | { readonly exitCode: number; readonly outputTail: string }
    | { readonly failed: string };
};

export type ExecInput = {
  readonly command: string;
  readonly cwd?: string;
  readonly env: Readonly<Record<string, CommandEnvValue>>;
  readonly secrets: ReadonlyArray<Redacted.Redacted>;
  readonly timeout: Duration.Duration;
};

const bodyBytes = (body: HttpBody.HttpBody) =>
  Match.valueTags(body, {
    Empty: () => Effect.succeed(Buffer.alloc(0)),
    Uint8Array: (bytesBody) => Effect.succeed(Buffer.from(bytesBody.body)),
    Raw: (rawBody) => Effect.succeed(Buffer.from(String(rawBody.body))),
    // No provider client sends exec's requests as a form.
    FormData: () => Effect.die(new Error("a form body")),
    Stream: (streamBody) =>
      Stream.runCollect(Stream.orDie(streamBody.stream)).pipe(
        Effect.map((chunks) => Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)))),
      ),
  });

const FAKE_API_KEY = Redacted.make("fake-api-key");

/**
 * Runs one `exec` through the real provider client that `makeProviderClient` builds, against a
 * fake of the provider's API, and records every request the provider received. It registers no
 * tests.
 */
export const runExec = (providerId: ProviderId, fakeOptions: FakeOptions, execInput: ExecInput) => {
  const fake = FAKE_PROVIDERS[providerId]?.(fakeOptions);
  if (fake === undefined) throw new Error(`no fake for ${providerId}`);
  const requests: Array<SeenRequest> = [];
  const httpClient = HttpClient.make(
    Effect.fnUntraced(function* (request, url) {
      const body = yield* bodyBytes(request.body);
      const fakeAnswer = fake({ method: request.method, url, headers: request.headers, body });
      requests.push({
        method: request.method,
        url: url.toString(),
        headers: { ...request.headers },
        body: fakeAnswer.bodyBesideScript ?? body.toString("utf8"),
      });
      return HttpClientResponse.fromWeb(request, fakeAnswer.response);
    }),
  );
  const program = Effect.gen(function* () {
    const circuitBreaker = yield* CircuitBreaker.make({
      tripPolicy: CircuitBreaker.consecutive(1_000),
      openDuration: Schedule.spaced("1 minute"),
    });
    const providerClient = makeProviderClient(providerId, {
      apiKey: FAKE_API_KEY,
      apiUrl: null,
      settings: {},
      httpClient,
      callGuards: { circuitBreaker, circuitKey: providerId, whenUnauthorized: Effect.void },
    });
    return yield* Effect.exit(providerClient.exec({ externalId: "sandbox-1", ...execInput }));
  }).pipe(
    Effect.scoped,
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each exec is its own program, run by the oracle's driver
    Effect.provide(Layer.mergeAll(CircuitBreaker.layerStoreMemory(), Logger.layer([]))),
  );
  return (
    Effect.runPromise(program)
      .then((exit): ExecRun => {
        if (Exit.isSuccess(exit)) return { requests, answer: exit.value };
        const providerError = Cause.findErrorOption(exit.cause);
        if (Option.isSome(providerError))
          return { requests, answer: { failed: providerError.value.message } };
        return { requests, answer: { failed: Cause.pretty(exit.cause) } };
      })
      // A client that throws while it is made fails the program itself, outside exec's exit.
      .catch((error: Error): ExecRun => ({ requests, answer: { failed: String(error) } }))
  );
};
