import { Api } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";

import { Invitation } from "./Invitation.ts";

export const InvitationHandlers = HttpApiBuilder.group(
  Api,
  "invitation",
  Effect.fn(function* (handlers) {
    const invitation = yield* Invitation;
    return handlers.handleAll({
      preview: ({ params }) => invitation.preview(params.invitationId),
    });
  }),
).pipe(Layer.provide(Invitation.layer));
