import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/**
 * Work a request leaves for after its response, on the request's own connections, so nobody waits
 * for it. Outside a Worker it runs at once.
 */
export const AfterResponse = Context.Reference<{
  readonly defer: (effect: Effect.Effect<void>) => Effect.Effect<void>;
}>("@sbx/server/http/AfterResponse", { defaultValue: () => ({ defer: (effect) => effect }) });
