import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import * as Option from "effect/Option";

import { Routes } from "./http/routes.ts";
import { previewLabelOf } from "./preview/previewAddress.ts";
import { PreviewRoutes } from "./preview/PreviewRoutes.ts";
import { ServerConfig } from "./ServerConfig.ts";

/** Split by host, since Effect's router matches paths only and every path on a preview host is the app's. */
export const workerHttp = Effect.gen(function* () {
  const { previewUrl } = yield* ServerConfig;
  const appHandler = yield* HttpRouter.toHttpEffect(Routes);
  const previewHandler = yield* HttpRouter.toHttpEffect(PreviewRoutes);
  // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- the routers are built once; the handler this returns runs per request
  return Effect.gen(function* () {
    const httpServerRequest = yield* HttpServerRequest.HttpServerRequest;
    const previewLabel = previewLabelOf(previewUrl, httpServerRequest.headers.host ?? "");
    if (Option.isSome(previewLabel)) return yield* previewHandler;
    return yield* appHandler;
  });
});
