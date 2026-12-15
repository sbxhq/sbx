# Effect guides

Where to read about Effect 4. The links point into `.repos/effect`, the Effect repository at
the exact version we install, so they always match our code. Agents start from
`node_modules/effect/AGENTS.md`, which links the same pages.

## Start here

- [LLMS.md](../.repos/effect/LLMS.md): an overview of Effect 4 and its modules
- [AI docs index](../.repos/effect/ai-docs/src/index.md): the guided examples below, in one list
- [Migrating from v3 to v4](../.repos/effect/migration/v3-to-v4.md), when an older blog post or answer
  looks wrong

## Writing Effects

- [Effect.gen](../.repos/effect/ai-docs/src/01_effect/01_basics/01_effect-gen.ts) and
  [Effect.fn / Effect.fnUntraced](../.repos/effect/ai-docs/src/01_effect/01_basics/02_effect-fn.ts): when to use which
- [Creating effects](../.repos/effect/ai-docs/src/01_effect/01_basics/10_creating-effects.ts): `succeed`,
  `sync`, `tryPromise` and the like
- [Generators](../.repos/effect/migration/generators.md) and [yieldable values](../.repos/effect/migration/yieldable.md)

## Schema

- [SCHEMA.md](../.repos/effect/packages/effect/SCHEMA.md): the full guide. "Constructors" covers `make`
  and `withConstructorDefault`.
- [Schema basics](../.repos/effect/ai-docs/src/01_effect/02_schema/10_schema-basics.ts)
- [Schema in v4 vs v3](../.repos/effect/migration/schema.md)

## Services and layers

- [Defining a service](../.repos/effect/ai-docs/src/01_effect/03_services/01_service.ts)
- [References](../.repos/effect/ai-docs/src/01_effect/03_services/10_reference.ts)
- [Composing layers](../.repos/effect/ai-docs/src/01_effect/03_services/20_layer-composition.ts) and
  [building a layer from an Effect](../.repos/effect/ai-docs/src/01_effect/03_services/20_layer-unwrap.ts)
- [Services in v4](../.repos/effect/migration/services.md) and [layer memoization](../.repos/effect/migration/layer-memoization.md)

## Errors

- [Error handling](../.repos/effect/ai-docs/src/01_effect/04_errors/01_error-handling.ts): `Schema.TaggedError`
- [Catching by tag](../.repos/effect/ai-docs/src/01_effect/04_errors/10_catch-tags.ts)
- [Errors with reasons](../.repos/effect/ai-docs/src/01_effect/04_errors/20_reason-errors.ts)
- [Errors in v4](../.repos/effect/migration/error-handling.md) and [Cause](../.repos/effect/migration/cause.md)

## Resources and running

- [acquireRelease](../.repos/effect/ai-docs/src/01_effect/05_resources/10_acquire-release.ts),
  [layers with side effects](../.repos/effect/ai-docs/src/01_effect/05_resources/20_layer-side-effects.ts),
  [LayerMap](../.repos/effect/ai-docs/src/01_effect/05_resources/30_layer-map.ts)
- [Scope](../.repos/effect/migration/scope.md)
- [runMain](../.repos/effect/ai-docs/src/01_effect/06_running/10_run-main.ts) and
  [launching a layer](../.repos/effect/ai-docs/src/01_effect/06_running/20_layer-launch.ts)
- [ManagedRuntime](../.repos/effect/ai-docs/src/04_integration/10_managed-runtime.ts): running Effects from
  non-Effect code (the web app's API client)
- [Runtime](../.repos/effect/migration/runtime.md), [forking](../.repos/effect/migration/forking.md),
  [keeping fibers alive](../.repos/effect/migration/fiber-keep-alive.md)

## HTTP

- [HTTPAPI.md](../.repos/effect/packages/effect/HTTPAPI.md): the full HttpApi guide
- [HttpApi server](../.repos/effect/ai-docs/src/51_http-server/10_basics.ts), with its
  [example app](../.repos/effect/ai-docs/src/51_http-server/fixtures) (contract, domain, service, handlers),
  and [testing it](../.repos/effect/ai-docs/src/51_http-server/20_testing.ts)
- [HttpClient](../.repos/effect/ai-docs/src/50_http-client/10_basics.ts)

## Configuration, time, retries, logs

- [CONFIG.md](../.repos/effect/packages/effect/CONFIG.md)
- [DateTime](../.repos/effect/ai-docs/src/07_datetime/10_creating-and-formatting.ts) and
  [time zones](../.repos/effect/ai-docs/src/07_datetime/20_time-zones.ts)
- [Schedule](../.repos/effect/ai-docs/src/06_schedule/10_schedules.ts): retries with backoff
- [Logging](../.repos/effect/ai-docs/src/08_observability/10_logging.ts) and
  [tracing](../.repos/effect/ai-docs/src/08_observability/20_otlp-tracing.ts)

## Further

- [SQL](../.repos/effect/ai-docs/src/40_sql/10_basics.ts), [streams](../.repos/effect/ai-docs/src/03_stream),
  [batching](../.repos/effect/ai-docs/src/05_batching/10_request-resolver.ts),
  [testing](../.repos/effect/ai-docs/src/09_testing), [CLI](../.repos/effect/ai-docs/src/70_cli/10_basics.ts),
  [AI](../.repos/effect/ai-docs/src/71_ai), [cluster](../.repos/effect/ai-docs/src/80_cluster)
