import {
  allows,
  type CurrentUser,
  leaveRefusalOf,
  MemberRemovalRefused,
  memberRemovalRefusalOf,
  newId,
  OrganizationNotFound,
  type OwnershipTransfer,
  OwnershipTransferRefused,
  type OrganizationId,
  type OrganizationRole,
  planRenews,
  RoleNotAllowed,
  roleOf,
  roleRefusalOf,
  type SlugChange,
  TeamDeletionRefused,
  teamDeletionRefusalOf,
  TeamLeaveRefused,
  type UserId,
} from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { OrganizationDeletionRequest } from "../account/api/OrganizationDeletionRequest.ts";
import { AgentAccount } from "../agent/AgentAccount.ts";
import { Auth } from "../auth/Auth.ts";
import { AuthStore } from "../auth/AuthStore.ts";
import { BillingPlan } from "../billing/BillingPlan.ts";
import { GitHubApply, GitHubApplyJob, githubKeyOf, GitHubEvent } from "../github/messages.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { SandboxStore } from "../sandbox/SandboxStore.ts";

/** A member's row as `AuthStore.memberRolesOf` reads it, locked. */
type MemberRole = { readonly userId: string; readonly role: string };

/** An organization the person is in, as its admins change it beyond Better Auth's own fields. */
export class Organization extends Context.Service<Organization>()(
  "@sbx/server/organization/Organization",
  {
    make: Effect.gen(function* () {
      const auth = yield* Auth;
      const authStore = yield* AuthStore;
      const billingPlan = yield* BillingPlan;
      const sandboxStore = yield* SandboxStore;
      const outbox = yield* Outbox;
      const agentAccount = yield* AgentAccount;
      const organizationDeletionRequest = yield* OrganizationDeletionRequest;

      const notMember = new OrganizationNotFound({ message: "You're not a member of this team." });

      const roleOfPerson = Effect.fn("Organization.roleOfPerson")(function* (
        userId: UserId,
        organizationId: OrganizationId,
      ) {
        const storedRole = yield* auth.roleIn(userId, organizationId);
        if (storedRole === null) return yield* notMember;
        return roleOf(storedRole);
      });

      /**
       * What the leaving and deleting rules read, with the members' rows locked, so two members
       * leaving at once can't both leave the team without an owner.
       */
      const teamExitOf = Effect.fn("Organization.teamExitOf")(function* (
        userId: UserId,
        organizationId: OrganizationId,
        organizationRole: OrganizationRole | null,
      ) {
        const kind = yield* authStore.organizationKind(organizationId);
        if (Option.isNone(kind)) return yield* notMember;
        const memberRoles = yield* authStore.memberRolesOf(organizationId);
        if (!memberRoles.some((memberRole) => memberRole.userId === userId)) {
          return yield* notMember;
        }
        return {
          personal: kind.value.personal,
          memberRoles: memberRoles.map((memberRole) => roleOf(memberRole.role)),
          role: organizationRole ?? "member",
          renewingPlan: planRenews(yield* billingPlan.currentSubscription(organizationId)),
        };
      });

      /** Out of the team: its repositories are checked for someone left who can push to them. */
      const dropMembership = Effect.fn("Organization.dropMembership")(function* (
        organizationId: OrganizationId,
        userId: UserId,
      ) {
        yield* authStore.removeMember(organizationId, userId);
        const gitHubEvent = GitHubEvent.cases.MemberLeft.make({ organizationId });
        yield* outbox.enqueue(GitHubApplyJob, {
          queue: githubKeyOf(gitHubEvent),
          deduplicationKey: `${gitHubEvent._tag}:${newId("check")}`,
          organizationId: null,
          payload: GitHubApply.make({ gitHubEvent }),
        });
      });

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
        if (role === null) return yield* notMember;
        if (!allows(role, "changeSlug")) {
          return yield* new RoleNotAllowed({
            message: roleRefusalOf("changeSlug"),
            action: "changeSlug",
          });
        }
        yield* authStore.changeSlug(organizationId, slugChange.slug);
        return slugChange;
      });

      /**
       * The person goes from the team, with the sandboxes they created there, which nobody else
       * can get into, and their agent accounts there, whose controllers would run for nobody. What
       * is theirs goes first, so a request cut off midway is finished by asking again; `refusalOf`
       * is asked before and again with the rows locked, since someone may have left meanwhile, and
       * a refusal then keeps them in the team without these.
       */
      const removePerson = Effect.fn("Organization.removePerson")(function* <E>(
        organizationId: OrganizationId,
        userId: UserId,
        refusalOf: (memberRoles: ReadonlyArray<MemberRole>) => Effect.Effect<void, E>,
      ) {
        const refuseOrRemove = Effect.fnUntraced(function* (remove: boolean) {
          yield* refusalOf(yield* authStore.memberRolesOf(organizationId));
          if (remove) yield* dropMembership(organizationId, userId);
        }, outbox.withTransaction);
        yield* refuseOrRemove(false);
        yield* sandboxStore.deleteSandboxesOf(organizationId, userId);
        yield* agentAccount.removeAccountsOf({ userId, organizationId });
        yield* refuseOrRemove(true);
      });

      const leaveTeam = Effect.fn("Organization.leaveTeam")(function* (
        currentUser: CurrentUser["Service"],
        organizationId: OrganizationId,
      ) {
        const { userId } = currentUser;
        const organizationRole = yield* roleOfPerson(userId, organizationId);
        yield* removePerson(
          organizationId,
          userId,
          Effect.fnUntraced(function* () {
            const refusal = leaveRefusalOf(
              yield* teamExitOf(userId, organizationId, organizationRole),
            );
            if (refusal !== null) return yield* new TeamLeaveRefused({ message: refusal });
          }),
        );
        yield* Effect.logInfo("A member left a team", { organizationId, userId });
      });

      /** Someone who manages people removes another member, as they would leave. */
      const removeMember = Effect.fn("Organization.removeMember")(function* (
        currentUser: CurrentUser["Service"],
        organizationId: OrganizationId,
        removedUserId: UserId,
      ) {
        yield* removePerson(
          organizationId,
          removedUserId,
          Effect.fnUntraced(function* (memberRoles) {
            const roleOfMember = (userId: UserId) => {
              const memberRole = memberRoles.find((member) => member.userId === userId);
              if (memberRole === undefined) return null;
              return roleOf(memberRole.role);
            };
            const role = roleOfMember(currentUser.userId);
            if (role === null) return yield* notMember;
            if (!allows(role, "managePeople")) {
              return yield* new RoleNotAllowed({
                message: roleRefusalOf("managePeople"),
                action: "managePeople",
              });
            }
            const refusal = memberRemovalRefusalOf({
              self: removedUserId === currentUser.userId,
              removedRole: roleOfMember(removedUserId),
              role,
            });
            if (refusal !== null) return yield* new MemberRemovalRefused({ message: refusal });
          }),
        );
        yield* Effect.logInfo("A member was removed from a team", {
          organizationId,
          userId: removedUserId,
        });
      });

      /**
       * Its last member deletes the team: everything in it goes, as a personal organization goes
       * with its account, and they are moved to their own workspace.
       */
      const deleteTeam = Effect.fn("Organization.deleteTeam")(function* (
        currentUser: CurrentUser["Service"],
        organizationId: OrganizationId,
      ) {
        const { userId } = currentUser;
        const organizationRole = yield* roleOfPerson(userId, organizationId);
        // Checked with the organization locked, and its invitations dropped before the lock goes,
        // so nobody joins a team that is being emptied.
        yield* Effect.gen(function* () {
          const refusal = teamDeletionRefusalOf(
            yield* teamExitOf(userId, organizationId, organizationRole),
          );
          if (refusal !== null) return yield* new TeamDeletionRefused({ message: refusal });
          yield* authStore.deleteInvitationsOf(organizationId);
        }).pipe(outbox.withTransaction);
        yield* organizationDeletionRequest.request(organizationId);
        yield* dropMembership(organizationId, userId).pipe(outbox.withTransaction);
        yield* Effect.logInfo("A team was deleted", { organizationId, userId });
      });

      /**
       * Another member becomes an owner and the person handing over stays on as an admin, in one
       * transaction, so the team never has no owner and never two by accident.
       */
      const transferOwnership = Effect.fn("Organization.transferOwnership")(function* (
        currentUser: CurrentUser["Service"],
        organizationId: OrganizationId,
        ownershipTransfer: OwnershipTransfer,
      ) {
        const { userId } = currentUser;
        yield* Effect.gen(function* () {
          const memberRoles = yield* authStore.memberRolesOf(organizationId);
          const own = memberRoles.find((memberRole) => memberRole.userId === userId);
          if (own === undefined) return yield* notMember;
          if (roleOf(own.role) !== "owner") {
            return yield* new RoleNotAllowed({
              message: roleRefusalOf("manageOwners"),
              action: "manageOwners",
            });
          }
          if (ownershipTransfer.userId === userId) {
            return yield* new OwnershipTransferRefused({ message: "You're its owner already." });
          }
          if (!memberRoles.some((memberRole) => memberRole.userId === ownershipTransfer.userId)) {
            return yield* new OwnershipTransferRefused({
              message: "They aren't in this team any more.",
            });
          }
          yield* authStore.setRole(organizationId, ownershipTransfer.userId, "owner");
          yield* authStore.setRole(organizationId, userId, "admin");
        }).pipe(outbox.withTransaction);
        yield* Effect.logInfo("A team's ownership was handed over", { organizationId });
      });

      return {
        changeSlug,
        transferOwnership,
        removeMember,
        leaveTeam,
        deleteTeam,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Auth.layer),
    Layer.provide(AuthStore.layer),
    Layer.provide(BillingPlan.layer),
    Layer.provide(SandboxStore.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(AgentAccount.layer),
    Layer.provide(OrganizationDeletionRequest.layer),
  );
}
