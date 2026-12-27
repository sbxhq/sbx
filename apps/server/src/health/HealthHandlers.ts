import { Api } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Health } from "./Health.ts";

export const HealthHandlers = HttpApiBuilder.group(
  Api,
  "health",
  Effect.fn(function* (handlers) {
    const health = yield* Health;
    return handlers.handleAll({
      health: () =>
        health.check.pipe(Effect.as({ status: "ok" as const, database: "ok" as const })),
    });
  }),
).pipe(Layer.provide(Health.layer));
