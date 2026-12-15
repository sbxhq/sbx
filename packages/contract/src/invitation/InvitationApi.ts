import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import * as Schema from "effect/Schema";

import { InvitationNotFound } from "./errors.ts";
import { InvitationId } from "../ids.ts";

export const InvitationPreview = Schema.Struct({
  email: Schema.String,
  organizationName: Schema.String,
  inviterName: Schema.String,
});
export type InvitationPreview = typeof InvitationPreview.Type;

export class InvitationApi extends HttpApiGroup.make("invitation")
  .add(
    HttpApiEndpoint.get("preview", "/:invitationId", {
      params: { invitationId: InvitationId },
      success: InvitationPreview,
      error: InvitationNotFound,
    }),
  )
  .prefix("/api/invitations") {}
