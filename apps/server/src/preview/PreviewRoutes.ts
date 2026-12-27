import * as Effect from "effect/Effect";
import { HttpRouter, type HttpServerRequest } from "effect/http";
import * as Layer from "effect/Layer";

import { Preview } from "./Preview.ts";
import { PreviewAuthentication } from "./PreviewAuthentication.ts";
import { SIGN_IN_PATH } from "./previewPages.ts";
import { PreviewSignIn } from "./PreviewSignIn.ts";

/**
 * The router of preview hosts (`<label>.<preview domain>`), apart from the app's: every path there
 * is the previewed app's, `/api` included. `workerHttp.ts` sends a preview host's requests here. sbx's
 * sign-in on the host is open to everyone, since it is how one gets in; every other path passes
 * the access check first.
 */
export const PreviewRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const preview = yield* Preview;
    const previewSignIn = yield* PreviewSignIn;
    return Layer.mergeAll(
      HttpRouter.add(
        "GET",
        SIGN_IN_PATH,
        (httpServerRequest: HttpServerRequest.HttpServerRequest) =>
          previewSignIn.redeem(httpServerRequest),
      ),
      HttpRouter.add("*", "*", (httpServerRequest: HttpServerRequest.HttpServerRequest) =>
        preview.serve(httpServerRequest),
      ).pipe(Layer.provide(PreviewAuthentication)),
    );
  }),
).pipe(Layer.provide(Preview.layer), Layer.provide(PreviewSignIn.layer));
