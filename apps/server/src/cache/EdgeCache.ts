import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * A data center's cache, shared by every isolate there (Cloudflare's Cache API): an isolate's own
 * memory is seldom the one the next request lands on. Keys are URLs on the preview apex, which only
 * this Worker's cache holds: a visitor's request there reaches the apex's own Worker, which never
 * reads it.
 */
export type EdgeCacheStore = {
  readonly match: (url: string) => Promise<string | undefined>;
  readonly put: (url: string, value: string, seconds: number) => Promise<void>;
  readonly delete: (url: string) => Promise<void>;
};

/** The current request's edge cache; none outside a Worker, where every read is a miss. */
export const EdgeCache = Context.Reference<EdgeCacheStore | null>("@sbx/server/cache/EdgeCache", {
  defaultValue: () => null,
});

class EdgeCacheFailed extends Schema.TaggedError<EdgeCacheFailed>()("EdgeCacheFailed", {
  cause: Schema.Defect(),
}) {}

const storeCall = <A>(call: (edgeCacheStore: EdgeCacheStore) => Promise<A>) =>
  Effect.service(EdgeCache).pipe(
    Effect.flatMap((edgeCacheStore) => {
      if (edgeCacheStore === null) return Effect.succeedNone;
      return Effect.tryPromise({
        try: () => call(edgeCacheStore),
        catch: (cause) => new EdgeCacheFailed({ cause }),
      }).pipe(Effect.asSome);
    }),
    // A cache that fails is a miss: the lookup it stands in front of still answers.
    Effect.catch((edgeCacheFailed) =>
      Effect.logWarning("The edge cache failed", edgeCacheFailed).pipe(Effect.as(Option.none())),
    ),
  );

/** `lookup`'s values, kept for `secondsOf` seconds; 0 keeps nothing. */
export const makeEdgeCached = <Key, A, I, E, R>(options: {
  readonly origin: string;
  readonly namespace: string;
  readonly keyOf: (key: Key) => string;
  readonly schema: Schema.Codec<A, I>;
  readonly lookup: (key: Key) => Effect.Effect<A, E, R>;
  readonly secondsOf: (value: A) => number;
}) => {
  const jsonSchema = Schema.fromJsonString(options.schema);
  const decodeCached = Schema.decodeUnknownOption(jsonSchema);
  const encodeCached = Schema.encodeEffect(jsonSchema);
  const urlOf = (key: Key) =>
    `${options.origin}/.sbx/edge-cache/${options.namespace}/${encodeURIComponent(options.keyOf(key))}`;

  const invalidate = (key: Key) =>
    storeCall((edgeCacheStore) => edgeCacheStore.delete(urlOf(key))).pipe(Effect.asVoid);

  const keep = Effect.fnUntraced(function* (key: Key, fresh: A, seconds: number) {
    const encoded = yield* encodeCached(fresh).pipe(Effect.orDie);
    yield* storeCall((edgeCacheStore) => edgeCacheStore.put(urlOf(key), encoded, seconds));
  });

  const get = Effect.fnUntraced(function* (key: Key) {
    const cached = Option.flatMap(
      Option.flatMap(
        yield* storeCall((edgeCacheStore) => edgeCacheStore.match(urlOf(key))),
        Option.fromUndefinedOr,
      ),
      decodeCached,
    );
    if (Option.isSome(cached)) return cached.value;
    const fresh = yield* options.lookup(key);
    const seconds = options.secondsOf(fresh);
    if (seconds > 0) yield* keep(key, fresh, seconds);
    return fresh;
  });

  /** Looks the key up past the cache, and keeps the answer or drops what was kept. */
  const refresh = Effect.fnUntraced(function* (key: Key) {
    const fresh = yield* options.lookup(key);
    const seconds = options.secondsOf(fresh);
    if (seconds > 0) yield* keep(key, fresh, seconds);
    else yield* invalidate(key);
    return fresh;
  });

  return { get, refresh, invalidate };
};
