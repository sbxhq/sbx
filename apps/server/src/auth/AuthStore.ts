import type { InvitationId, OrganizationId, UserId } from "@sbx/contract";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { Database } from "../database/Database.ts";
import { invitations, members, organizations, users } from "./schema.ts";

/** Better Auth's tables as the rest of sbx reads them, through the server's own connection pool. */
export class AuthStore extends Context.Service<AuthStore>()("@sbx/server/auth/AuthStore", {
  make: Effect.gen(function* () {
    const database = yield* Database;

    /** The personal one first, then by name. */
    const organizationsOf = Effect.fn("AuthStore.organizationsOf")(function* (userId: UserId) {
      return yield* database
        .select({
          id: organizations.id,
          name: organizations.name,
          personal: organizations.personal,
        })
        .from(members)
        .innerJoin(organizations, eq(organizations.id, members.organizationId))
        .where(eq(members.userId, userId))
        .orderBy(desc(organizations.personal), asc(organizations.name))
        .pipe(Effect.orDie);
    });

    /** None once it expired or was answered. */
    const pendingInvitation = Effect.fn("AuthStore.pendingInvitation")(function* (
      invitationId: InvitationId,
    ) {
      const now = DateTime.toDate(yield* DateTime.now);
      const [invitationDetails] = yield* database
        .select({
          email: invitations.email,
          organizationName: organizations.name,
          inviterName: users.name,
        })
        .from(invitations)
        .innerJoin(organizations, eq(organizations.id, invitations.organizationId))
        .innerJoin(users, eq(users.id, invitations.inviterId))
        .where(
          and(
            eq(invitations.id, invitationId),
            eq(invitations.status, "pending"),
            gt(invitations.expiresAt, now),
          ),
        )
        .pipe(Effect.orDie);
      return Option.fromNullishOr(invitationDetails);
    });

    /**
     * Holds the organization's row until the transaction it runs in ends, so what is counted
     * against its plan is counted one transaction at a time. `no key update` still lets rows that
     * point at the organization be inserted meanwhile.
     */
    const lockOrganization = Effect.fn("AuthStore.lockOrganization")(function* (
      organizationId: OrganizationId,
    ) {
      yield* database
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .for("no key update")
        .pipe(Effect.orDie);
    });

    return { organizationsOf, pendingInvitation, lockOrganization };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(Database.layer));
}
