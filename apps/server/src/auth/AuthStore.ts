import {
  type InvitationId,
  MAX_SLUG_ATTEMPTS,
  newId,
  type OrganizationId,
  OrganizationSlugTaken,
  SLUG_SUFFIXES,
  slugCandidateOf,
  teamSlugBaseOf,
  UserId,
} from "@sbx/contract";
import { and, asc, count, desc, eq, gt } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Result from "effect/Result";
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
          slug: organizations.slug,
          personal: organizations.personal,
        })
        .from(members)
        .innerJoin(organizations, eq(organizations.id, members.organizationId))
        .where(eq(members.userId, userId))
        .orderBy(desc(organizations.personal), asc(organizations.name))
        .pipe(Effect.orDie);
    });

    /** None for an organization that doesn't exist. */
    const organizationName = Effect.fn("AuthStore.organizationName")(function* (
      organizationId: OrganizationId,
    ) {
      const [namedOrganization] = yield* database
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .pipe(Effect.orDie);
      return Option.fromNullishOr(namedOrganization?.name);
    });

    /** None for a user that doesn't exist. */
    const personOf = Effect.fn("AuthStore.personOf")(function* (userId: UserId) {
      const [person] = yield* database
        .select({ name: users.name, email: users.email })
        .from(users)
        .where(eq(users.id, userId))
        .pipe(Effect.orDie);
      return Option.fromNullishOr(person);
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
        const exists = database
          .select({ id: organizations.id })
          .from(organizations)
          .where(eq(organizations.id, team.organizationId))
          .pipe(Effect.map((existingTeams) => existingTeams.length > 0));
        if (yield* exists) return true;
        const slugBase = teamSlugBaseOf(team.name);
        // A row that conflicts is skipped: one with this id is a sync that got here first, and a
        // taken slug gets another suffix on the next try.
        for (let attempt = 0; attempt <= MAX_SLUG_ATTEMPTS; attempt += 1) {
          const created = yield* database
            .insert(organizations)
            .values({
              id: team.organizationId,
              name: team.name,
              slug: slugCandidateOf(
                slugBase,
                attempt,
                yield* Random.nextIntBetween(0, SLUG_SUFFIXES, { halfOpen: true }),
              ),
              personal: false,
              createdAt,
            })
            .onConflictDoNothing()
            .returning({ id: organizations.id });
          if (created.length > 0) break;
          if (yield* exists) return true;
          if (attempt === MAX_SLUG_ATTEMPTS) {
            return yield* Effect.die(new Error(`No free slug for ${slugBase}.`));
          }
        }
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

    /**
     * Fails when another organization has the slug; the same slug again changes nothing. The
     * unique index decides, so two organizations taking one slug at once can't both have it: the
     * update that loses fails, and the slug's holder says why.
     */
    const changeSlug = Effect.fn("AuthStore.changeSlug")(function* (
      organizationId: OrganizationId,
      slug: string,
    ) {
      const slugUpdate = yield* database
        .update(organizations)
        .set({ slug })
        .where(eq(organizations.id, organizationId))
        .pipe(Effect.result);
      if (Result.isSuccess(slugUpdate)) return;
      const [holder] = yield* database
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.slug, slug))
        .pipe(Effect.orDie);
      if (holder !== undefined && holder.id !== organizationId) {
        return yield* new OrganizationSlugTaken({ message: `${slug} is taken. Try another.` });
      }
      return yield* Effect.die(slugUpdate.failure);
    });

    return {
      changeSlug,
      organizationName,
      personOf,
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
