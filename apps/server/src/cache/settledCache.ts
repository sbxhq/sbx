import * as Cache from "effect/Cache";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as Option from "effect/Option";

export interface SettledCache<Key, A, E, R> {
  readonly get: (key: Key) => Effect.Effect<A, E, R>;
  readonly invalidate: (key: Key) => Effect.Effect<void>;
}

/**
 * Shares only finished lookups: workerd cancels an invocation left waiting on another's work, so
 * every miss runs the caller's own lookup, on its own connections.
 */
export const makeSettledCache = <Key, A, E, R>(
  lookup: (key: Key) => Effect.Effect<A, E, R>,
  options: {
    readonly capacity: number;
    readonly timeToLive: (
      exit: Exit.Exit<NoInfer<A>, NoInfer<E>>,
      key: NoInfer<Key>,
    ) => Duration.Input;
  },
): Effect.Effect<SettledCache<Key, A, E, R>> =>
  // Entries come only from `Cache.set`, so none is ever in flight.
  Cache.makeWith(lookup, {
    capacity: options.capacity,
    timeToLive: options.timeToLive,
    requireServicesAt: "lookup",
  }).pipe(
    Effect.map((settled) => ({
      get: (key: Key) =>
        Cache.getSuccess(settled, key).pipe(
          Effect.flatMap(
            Option.match({
              onSome: Effect.succeed,
              onNone: () => lookup(key).pipe(Effect.tap((fresh) => Cache.set(settled, key, fresh))),
            }),
          ),
        ),
      invalidate: (key: Key) => Cache.invalidate(settled, key),
    })),
  );

export const cachedSettled = <A, E, R>(
  lookup: Effect.Effect<A, E, R>,
  timeToLive: (exit: Exit.Exit<NoInfer<A>, NoInfer<E>>) => Duration.Input,
): Effect.Effect<Effect.Effect<A, E, R>> =>
  makeSettledCache((_key: "value") => lookup, { capacity: 1, timeToLive }).pipe(
    Effect.map((settledCache) => settledCache.get("value")),
  );
