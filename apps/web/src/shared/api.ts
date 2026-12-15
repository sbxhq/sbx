import { Api } from "@sbx/contract";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";

export class ApiClient extends Context.Service<ApiClient>()("@sbx/web/shared/ApiClient", {
  make: HttpApiClient.make(Api),
}) {
  static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(FetchHttpClient.layer));
}

const runtime = ManagedRuntime.make(ApiClient.layer);

export const runApi = <A, E>(
  call: (client: ApiClient["Service"]) => Effect.Effect<A, E>,
  abortSignal?: AbortSignal,
): Promise<A> => {
  const options: { signal?: AbortSignal } = {};
  if (abortSignal !== undefined) options.signal = abortSignal;
  return runtime.runPromise(
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return yield* call(client);
    }),
    options,
  );
};
