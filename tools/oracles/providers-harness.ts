import type { ProviderId } from "@sbx/contract";
import type { ProviderSandboxState } from "@sbx/server/connection/provider/ProviderClient";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as CircuitBreaker from "effect/persistence/CircuitBreaker";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

/**
 * What the provider-contract oracle shares with the fakes of each provider's API: one request and
 * answer as plain data, the table of VMs a fake keeps, and the HTTP client that carries a provider
 * client's requests to a fake, losing an answer or refusing a request where a history says so. It
 * registers no tests.
 */

export type FakeRequest = {
  readonly method: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
};

export type FakeAnswer = {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: string;
};

/**
 * One VM the provider holds, as the oracle reads it. `label` is the value of sbx's label (`null`
 * when it has none), `native` the provider's own word for its state, and `origin` the step of the
 * history that made it (a negative number for a VM that was there before the history began).
 */
export type FakeVm = {
  readonly externalId: string;
  readonly label: string | null;
  readonly native: string;
  readonly origin: number;
};

/** A VM that is there before the history begins: another sandbox's, another install's, a person's. */
type SeededVm = {
  readonly label: string | null;
  readonly native: string;
  readonly origin: number;
};

/** What every fake shares with the driver: the step now running, which a new VM records. */
export type FakeWorld = {
  step: number;
};

export type ProviderFake = {
  readonly answer: (fakeRequest: FakeRequest) => FakeAnswer;
  /** The VMs the provider still holds; a deleted one is not among them. */
  readonly vms: () => ReadonlyArray<FakeVm>;
  readonly seed: (seededVm: SeededVm) => string;
  /** The provider moves a VM on its own (an idle sleep, a stop from inside the VM). */
  readonly setNative: (externalId: string, native: string) => void;
  /**
   * Finishes what the provider does in the background (a pause still saving, a VM still booting),
   * as it would while the workflow waits for a settled state before its next step.
   */
  readonly settle: () => void;
};

/**
 * What the oracle knows about one provider, from its public API documentation: the words it uses
 * for a VM's states and what each means in sbx's words, whether a retried create can find the
 * first create's VM, and how to stand up a fake of its API.
 */
export type ProviderSpec = {
  readonly providerId: ProviderId;
  readonly apiKey: string;
  /** The connection's settings besides its key, by the provider's `connection_settings`. */
  readonly settings: Readonly<Record<string, string>>;
  /** An image the fake knows, as `buildImage` would have returned it. */
  readonly image: string;
  /** The provider's states a VM can be in, and the state sbx's `state()` owes for each. */
  readonly states: Readonly<Record<string, ProviderSandboxState>>;
  /** The provider's states of a VM it still answers for but that is gone for sbx (terminated). */
  readonly gone: ReadonlyArray<string>;
  /** The provider's state of a VM that runs, and of one sbx paused, as a create and a pause leave it. */
  readonly running: string;
  readonly paused: string;
  /** Whether the provider has a create key or a unique name, so a retried create finds the first's VM. */
  readonly createKey: boolean;
  /** An id in the provider's own form that no VM ever had. */
  readonly neverExisted: string;
  readonly makeFake: (world: FakeWorld) => ProviderFake;
};

/**
 * Where one call's requests go wrong. `lost` delivers the `at`-th request (from 1), so the provider
 * acts on it, and loses its answer and every answer after it: the caller is gone. `answers` answers
 * the `at`-th request with `status` before the provider does anything.
 */
export type Cut =
  | { readonly kind: "lost"; readonly at: number }
  | { readonly kind: "answers"; readonly at: number; readonly status: number };

/** How one call's requests reach the fake, and how many it sent. */
export type Transport = {
  cut: Cut | null;
  requests: number;
  /** Requests a single call may send, to bound a client that polls instead of answering. */
  readonly budget: number;
};

const decoder = new TextDecoder();

const bodyText = (body: { readonly _tag: string }) => {
  if ("body" in body && body.body instanceof Uint8Array) return decoder.decode(body.body);
  if ("body" in body && typeof body.body === "string") return body.body;
  return "";
};

/** The body of an answer the transport gives instead of the provider's. */
const refusalBody = (status: number) =>
  JSON.stringify({ error: { message: `the provider answered ${status}` } });

const noBodyStatuses = new Set([204, 205, 304]);

export const fakeHttpClient = (
  providerFake: ProviderFake,
  transport: Transport,
): HttpClient.HttpClient =>
  HttpClient.make((request, url) =>
    Effect.suspend(() => {
      transport.requests += 1;
      const lose = () =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              description: "the answer was lost",
            }),
          }),
        );
      if (transport.requests > transport.budget) return lose();
      const { cut } = transport;
      if (cut !== null && cut.kind === "lost" && transport.requests > cut.at) return lose();
      if (cut !== null && cut.kind === "answers" && transport.requests === cut.at) {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(refusalBody(cut.status), {
              status: cut.status,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      }
      const fakeAnswer = providerFake.answer({
        method: request.method,
        url,
        headers: request.headers,
        body: bodyText(request.body),
      });
      if (cut !== null && cut.kind === "lost" && transport.requests === cut.at) return lose();
      let body: string | null = fakeAnswer.body;
      if (noBodyStatuses.has(fakeAnswer.status)) body = null;
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(body, {
            status: fakeAnswer.status,
            headers: { "content-type": "application/json", ...fakeAnswer.headers },
          }),
        ),
      );
    }),
  );

/** Runs a program on a test clock, with the circuits in memory and no logs. */
export const runOnTestClock = <A>(
  program: Effect.Effect<A, never, CircuitBreaker.CircuitBreakerStore | Scope.Scope>,
): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(CircuitBreaker.layerStoreMemory(), TestClock.layer(), Logger.layer([])),
      ),
    ),
  );

export const json = (status: number, value: object): FakeAnswer => ({
  status,
  body: JSON.stringify(value),
});
