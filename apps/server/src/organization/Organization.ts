import {
  allows,
  type CurrentUser,
  OrganizationNotFound,
  type OrganizationId,
  RoleNotAllowed,
  roleRefusalOf,
  type SlugChange,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Auth } from "../auth/Auth.ts";
import { AuthStore } from "../auth/AuthStore.ts";

/** An organization the person is in, as its admins change it beyond Better Auth's own fields. */
export class Organization extends Context.Service<Organization>()(
  "@sbx/server/organization/Organization",
  {
    make: Effect.gen(function* () {
      const auth = yield* Auth;
      const authStore = yield* AuthStore;
      /**
       * Its pages move to the new address; the old one stops opening it. Asked of the organization
       * the path names, which needn't be the one the request is in.
       */
      const changeSlug = Effect.fn("Organization.changeSlug")(function* (
        currentUser: CurrentUser["Service"],
        organizationId: OrganizationId,
        slugChange: SlugChange,
      ) {
        const role = yield* auth.roleIn(currentUser.userId, organizationId);
        if (role === null) {
          return yield* new OrganizationNotFound({ message: "You're not a member of this team." });
        }
        if (!allows(role, "changeSlug")) {
          return yield* new RoleNotAllowed({
            message: roleRefusalOf("changeSlug"),
            action: "changeSlug",
          });
        }
        yield* authStore.changeSlug(organizationId, slugChange.slug);
        return slugChange;
      });
      return { changeSlug };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Auth.layer),
    Layer.provide(AuthStore.layer),
  );
}
