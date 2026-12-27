import { Effect } from "effect";

import type { ApiClient } from "./api-client.ts";

/**
 * Runs a call on sbx's API. The client and the API's definition load with the first call, beside
 * the page's own code, so the first paint never waits for them; route loaders can import this.
 */
export const runApi = async <A, E>(
  call: (client: ApiClient["Service"]) => Effect.Effect<A, E>,
  abortSignal?: AbortSignal,
): Promise<A> => {
  const apiClientModule = await import("./api-client.ts");
  const options: { signal?: AbortSignal } = {};
  if (abortSignal !== undefined) options.signal = abortSignal;
  return apiClientModule.ApiClient.runtime.runPromise(
    Effect.gen(function* () {
      const client = yield* apiClientModule.ApiClient;
      return yield* call(client);
    }),
    options,
  );
};
