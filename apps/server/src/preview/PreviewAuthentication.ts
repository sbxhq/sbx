import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import * as Layer from "effect/Layer";

import type { Actor } from "../sandbox/SandboxStore.ts";
import { Admission, PreviewSignIn } from "./PreviewSignIn.ts";

/** Who a preview request comes from once the access check let it in: who it wakes the sandbox as. */
export class PreviewVisitor extends Context.Service<PreviewVisitor, { readonly actor: Actor }>()(
  "@sbx/server/preview/PreviewVisitor",
) {}

/**
 * The access check in front of the preview, as `Authentication` is in front of `/api`: it answers
 * a request the preview may not serve itself (sign in first, 401, 403) and provides the visitor to
 * the rest.
 */
export const PreviewAuthentication = HttpRouter.middleware<{ provides: PreviewVisitor }>()(
  Effect.gen(function* () {
    const previewSignIn = yield* PreviewSignIn;
    return (preview) =>
      HttpServerRequest.HttpServerRequest.pipe(
        Effect.flatMap(previewSignIn.admit),
        Effect.flatMap((admission) => {
          if (Admission.$is("Answered")(admission)) return Effect.succeed(admission.response);
          return Effect.provideService(preview, PreviewVisitor, { actor: admission.actor });
        }),
      );
  }),
).layer.pipe(Layer.provide(PreviewSignIn.layer));
