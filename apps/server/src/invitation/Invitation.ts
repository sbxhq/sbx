import { InvitationNotFound, type InvitationId } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { AuthStore } from "../auth/AuthStore.ts";

export class Invitation extends Context.Service<Invitation>()("@sbx/server/invitation/Invitation", {
  make: Effect.gen(function* () {
    const authStore = yield* AuthStore;
    const preview = Effect.fn("Invitation.preview")(function* (invitationId: InvitationId) {
      const pendingInvitation = yield* authStore.pendingInvitation(invitationId);
      if (Option.isNone(pendingInvitation)) {
        return yield* new InvitationNotFound({
          message: "This invitation expired, was cancelled or was already answered.",
        });
      }
      return pendingInvitation.value;
    });
    return { preview };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(AuthStore.layer));
}
