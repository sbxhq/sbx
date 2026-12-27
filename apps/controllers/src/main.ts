import { BunRuntime, BunServices } from "@effect/platform-bun";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { SbxClient } from "./SbxClient.ts";
import { supervise } from "./supervise.ts";

supervise.pipe(
  Effect.scoped,
  Effect.provide(Layer.mergeAll(SbxClient.layer, BunServices.layer)),
  BunRuntime.runMain,
);
