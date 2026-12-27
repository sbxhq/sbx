import { type InvitationId, newId, type OrganizationId, UserId } from "@sbx/contract";
import { and, asc, count, desc, eq, gt } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql/SqlClient";

import { Database } from "../database/Database.ts";
import { invitations, members, organizations, users } from "./schema.ts";

const decodeUserId = Schema.decodeSync(UserId);

/** Better Auth's tables as the rest of sbx reads them, through the server's own connection pool. */
export class AuthStore extends Context.Service<AuthStore>()("@sbx/server/auth/AuthStore", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const client = yield* SqlClient;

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

    /** None for an organization that doesn't exist (yet: a team waiting for its checkout). */
    const organizationKind = Effect.fn("AuthStore.organizationKind")(function* (
      organizationId: OrganizationId,
    ) {
      const [organizationRecord] = yield* database
        .select({ personal: organizations.personal })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .pipe(Effect.orDie);
      return Option.fromNullishOr(organizationRecord);
    });

    /** Personal organizations made after `since`, with their owner's email address. */
    const personalOrganizationsSince = Effect.fn("AuthStore.personalOrganizationsSince")(function* (
      since: Date,
    ) {
      return yield* database
        .select({ organizationId: organizations.id, email: users.email })
        .from(organizations)
        .innerJoin(members, eq(members.organizationId, organizations.id))
        .innerJoin(users, eq(users.id, members.userId))
        .where(
          and(
            eq(organizations.personal, true),
            eq(members.role, "owner"),
            gt(organizations.createdAt, since),
          ),
        )
        .pipe(Effect.orDie);
    });

    const countMembers = Effect.fn("AuthStore.countMembers")(function* (
      organizationId: OrganizationId,
    ) {
      const [counted] = yield* database
        .select({ members: count() })
        .from(members)
        .where(eq(members.organizationId, organizationId))
        .pipe(Effect.orDie);
      return counted?.members ?? 0;
    });

    const memberIdsOf = Effect.fn("AuthStore.memberIdsOf")(function* (
      organizationId: OrganizationId,
    ) {
      const organizationMembers = yield* database
        .select({ userId: members.userId })
        .from(members)
        .where(eq(members.organizationId, organizationId))
        .pipe(Effect.orDie);
      return organizationMembers.map(({ userId }) => decodeUserId(userId));
    });

    /**
     * A team whose Team subscription was paid for before it existed, with the person who paid as
     * its owner. Nothing when it exists already, so an event delivered again changes nothing;
     * false when the owner no longer has an account.
     */
    const createPaidTeam = Effect.fn("AuthStore.createPaidTeam")(function* (team: {
      readonly organizationId: OrganizationId;
      readonly name: string;
      readonly ownerUserId: UserId;
    }) {
      const createdAt = DateTime.toDate(yield* DateTime.now);
      return yield* Effect.gen(function* () {
        const [owner] = yield* database
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, team.ownerUserId));
        if (owner === undefined) return false;
        const created = yield* database
          .insert(organizations)
          .values({
            id: team.organizationId,
            name: team.name,
            slug: team.organizationId,
            personal: false,
            createdAt,
          })
          .onConflictDoNothing()
          .returning({ id: organizations.id });
        if (created.length === 0) return true;
        yield* database.insert(members).values({
          id: newId("member"),
          organizationId: team.organizationId,
          userId: team.ownerUserId,
          role: "owner",
          createdAt,
        });
        return true;
      }).pipe(client.withTransaction, Effect.orDie);
    });

    return {
      organizationsOf,
      pendingInvitation,
      lockOrganization,
      organizationKind,
      personalOrganizationsSince,
      countMembers,
      memberIdsOf,
      createPaidTeam,
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(Database.layer));
}
