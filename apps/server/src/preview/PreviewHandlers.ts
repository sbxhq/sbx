import * as Effect from "effect/Effect";
import { HttpRouter, type HttpServerRequest } from "effect/http";
import * as Layer from "effect/Layer";

import { PreviewSignIn, SIGN_IN_START_PATH } from "./PreviewSignIn.ts";

/** Signing in to a private preview starts on the web app's origin, where sbx's session is. */
export const PreviewHandlers = Layer.unwrap(
  Effect.gen(function* () {
    const previewSignIn = yield* PreviewSignIn;
    return HttpRouter.add(
      "GET",
      SIGN_IN_START_PATH,
      (httpServerRequest: HttpServerRequest.HttpServerRequest) =>
        previewSignIn.start(httpServerRequest),
    );
  }),
).pipe(Layer.provide(PreviewSignIn.layer));
