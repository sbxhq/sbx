import * as Crypto from "node:crypto";

import { apiKey } from "@better-auth/api-key";
import { betterAuth, type OAuth2Tokens } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { symmetricDecodeJWT, symmetricEncodeJWT } from "better-auth/crypto";
import { bearer } from "better-auth/plugins/bearer";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { oneTimeToken } from "better-auth/plugins/one-time-token";
import { organization } from "better-auth/plugins/organization";
import { github } from "better-auth/social-providers";
import { and, eq, gt, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Pg from "pg";

import {
  CLI_CLIENT_ID,
  GitHubLinkBroken,
  GitHubNotLinked,
  InvitationId,
  MAX_SLUG_ATTEMPTS,
  newId,
  OrganizationId,
  type OrganizationRole,
  personalSlugBaseOf,
  roleOf,
  SLUG_SUFFIXES,
  slugCandidateOf,
  UserId,
} from "@sbx/contract";
import {
  addPasswordEmail,
  apiKeyCreatedEmail,
  deleteAccountEmail,
  existingAccountEmail,
  gitHubLinkedEmail,
  invitationEmail,
  passwordChangedEmail,
  resetPasswordEmail,
  verifyEmail,
} from "@sbx/email";

import * as authSchema from "./schema.ts";
import { BillingPlan } from "../billing/BillingPlan.ts";
import { type Mail, Mailer } from "../email/Mailer.ts";
import { sameSignature } from "../connection/provider/signatures.ts";
import { GitHubRest } from "../github/GitHubRest.ts";
import { GitHubApply, GitHubApplyJob, githubKeyOf, GitHubEvent } from "../github/messages.ts";
import { Outbox } from "../outbox/Outbox.ts";
import { organizationSecretPath } from "../secret/fields.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { BetterAuthCallFailed } from "./errors.ts";
import { invocationAuthPool } from "../database/InvocationDatabase.ts";

/** The invitation a sign-up names in its request body, which Better Auth leaves untyped. */
const decodeInvitationBody = Schema.decodeUnknownOption(
  Schema.Struct({ invitationId: InvitationId, invitationKey: Schema.String }),
);

/** The invitation link's key is derived for this alone. */
const INVITATION_KEY_PURPOSE = "sbx invitation link";

/** Longer than the 5 seconds before its end at which Better Auth renews a token, so none is renewed without the lock. */
const GITHUB_RENEWAL_MARGIN = Duration.minutes(1);
/** How long a renewal waits for another one of the same person's, and how long one may take. */
const GITHUB_RENEWAL_WAIT = "20s";
const GITHUB_RENEWAL_LIMIT = "15s";

const isOrganizationId = Schema.is(OrganizationId);
const isUserId = Schema.is(UserId);
const decodeOrganizationId = Schema.decodeSync(OrganizationId);

const table = (name: keyof typeof authSchema) => ({ modelName: name });

const betterAuthCall = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new BetterAuthCallFailed({ cause }) }).pipe(
    Effect.orDie,
  );

const idPrefixes: Partial<Record<string, string>> = {
  apikey: "api_key",
  deviceCode: "device_code",
  rateLimit: "rate_limit",
};

/** How long a link in a confirmation or password email works; the emails say so. */
const EMAIL_LINK_LIFETIME = Duration.hours(1);
/** How long an invitation can be accepted; its email says so. */
const INVITATION_LIFETIME = Duration.hours(48);

const decodeChangedPassword = Schema.decodeUnknownOption(
  Schema.Struct({ user: Schema.Struct({ name: Schema.String, email: Schema.String }) }),
);
const decodeDeletionRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    password: Schema.optional(Schema.String),
    token: Schema.optional(Schema.String),
  }),
);
/** Better Auth's name for the verification that holds a deletion link's token. */
const deletionIdentifierOf = (token: string) => `delete-account-${token}`;

const decodeCreatedApiKey = Schema.decodeUnknownOption(
  Schema.Struct({ name: Schema.NullOr(Schema.String), referenceId: Schema.String }),
);

const generateId = ({ model }: { readonly model: string }) =>
  newId(idPrefixes[model] ?? model.replaceAll("-", "_"));

export type AuthSession = {
  readonly user: { readonly id: string; readonly name: string; readonly email: string };
  readonly session: { readonly activeOrganizationId?: string | null | undefined };
};

const makeAuth = (options: {
  readonly database: ReturnType<typeof drizzle>;
  readonly secret: string;
  readonly baseURL: string;
  /** Origins accepted besides `baseURL`'s. */
  readonly trustedOrigins: ReadonlyArray<string>;
  readonly sendMail: (mail: Mail) => Promise<void>;
  /** Sends a notice about something that already happened; a failure is logged, not raised. */
  readonly sendNotice: (mail: Mail) => Promise<void>;
  /** False when the mail service didn't take it. */
  readonly sendInvitation: (mail: Mail) => Promise<boolean>;
  readonly createSecretFolder: (organizationId: OrganizationId) => Promise<void>;
  readonly githubApp: Option.Option<{ readonly clientId: string; readonly clientSecret: string }>;
  /** The addresses GitHub has verified for the token's user, the primary one first. */
  readonly verifiedGitHubAddresses: (accessToken: string) => Promise<ReadonlyArray<string>>;
  /** Who may make an account without an invitation, in lowercase; empty lets everyone. */
  readonly signUpAllowlist: ReadonlyArray<string>;
  /** Why the organization's plan has no room for one more person, or null when it has. */
  readonly memberRefusal: (organizationId: OrganizationId) => Promise<string | null>;
  /** Queues a new personal organization's trial; a failure is logged, as the reconcile retries. */
  readonly startTrial: (organizationId: OrganizationId) => Promise<void>;
  /** Queues a GitHub event's job; a failure is logged, as the hourly reconcile checks too. */
  readonly queueGitHubEvent: (gitHubEvent: GitHubEvent) => Promise<void>;
}) => {
  const { database } = options;
  /** Where the emails' links lead and their logo and fonts come from. */
  const appUrl = new URL(options.baseURL).origin;
  const githubApp = Option.getOrNull(options.githubApp);
  const githubOptions = {
    clientId: githubApp?.clientId ?? "",
    clientSecret: githubApp?.clientSecret ?? "",
  };
  const githubProvider = github(githubOptions);

  /** The first of these addresses someone in sbx has, in the order given. */
  const addressOfSomeone = async (addresses: ReadonlyArray<string>) => {
    if (addresses.length === 0) return undefined;
    const lowered = addresses.map((address) => address.toLowerCase());
    const people = await database
      .select({ email: authSchema.users.email })
      .from(authSchema.users)
      .where(inArray(sql`lower(${authSchema.users.email})`, lowered));
    const knownEmails = new Set(people.map((person) => person.email.toLowerCase()));
    return addresses.find((address) => knownEmails.has(address.toLowerCase()));
  };

  /**
   * Better Auth reads only GitHub's primary address. Among the addresses GitHub has verified, this
   * picks one someone in sbx has, so they land on their own account; otherwise the primary one.
   */
  const githubUserInfo = async (oAuth2Tokens: OAuth2Tokens) => {
    const userInfo = await githubProvider.getUserInfo(oAuth2Tokens);
    if (userInfo === null || oAuth2Tokens.accessToken === undefined) return null;
    const verifiedAddresses = await options.verifiedGitHubAddresses(oAuth2Tokens.accessToken);
    const email = (await addressOfSomeone(verifiedAddresses)) ?? verifiedAddresses[0] ?? null;
    return {
      user: { ...userInfo.user, email, emailVerified: email !== null },
      data: userInfo.data,
    };
  };
  const isPersonal = async (organizationId: string) => {
    if (!isOrganizationId(organizationId)) return false;
    const [organizationRecord] = await database
      .select({ personal: authSchema.organizations.personal })
      .from(authSchema.organizations)
      .where(eq(authSchema.organizations.id, organizationId));
    return organizationRecord?.personal === true;
  };

  // One lock per person, so two sign-ins at once can't both create a personal organization.
  const ensurePersonalOrganization = async (user: { id: string; name: string; email: string }) => {
    let created = false;
    const personalOrganizationId = await database.transaction(async (transaction) => {
      // oxlint-disable-next-line sbx/no-raw-sql -- a lock on the user's row would also wait for Better Auth's writes to it, which can be the transaction running this hook; this lock waits only for another call of this function
      await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${user.id}))`);
      const [personalMembership] = await transaction
        .select({
          organizationId: authSchema.members.organizationId,
          slug: authSchema.organizations.slug,
        })
        .from(authSchema.members)
        .innerJoin(
          authSchema.organizations,
          eq(authSchema.organizations.id, authSchema.members.organizationId),
        )
        .where(
          and(eq(authSchema.members.userId, user.id), eq(authSchema.organizations.personal, true)),
        )
        .limit(1);
      const slugBase = personalSlugBaseOf(user);
      // One made while a slug was its organization's id (by a Worker still on older code while
      // `workspace_slugs` had already run) gets a readable one at its person's next sign-in.
      const replaceIdSlug = async (
        organizationId: OrganizationId,
        attempt: number,
      ): Promise<void> => {
        const slug = slugCandidateOf(slugBase, attempt, Crypto.randomInt(SLUG_SUFFIXES));
        const [holder] = await transaction
          .select({ id: authSchema.organizations.id })
          .from(authSchema.organizations)
          .where(eq(authSchema.organizations.slug, slug));
        if (holder === undefined) {
          await transaction
            .update(authSchema.organizations)
            .set({ slug })
            .where(eq(authSchema.organizations.id, organizationId));
          return;
        }
        if (attempt >= MAX_SLUG_ATTEMPTS) throw new Error(`No free slug for ${slugBase}.`);
        await replaceIdSlug(organizationId, attempt + 1);
      };
      if (personalMembership !== undefined) {
        if (personalMembership.slug === personalMembership.organizationId) {
          await replaceIdSlug(decodeOrganizationId(personalMembership.organizationId), 0);
        }
        return personalMembership.organizationId;
      }
      const organizationId = decodeOrganizationId(newId("organization"));
      const createdAt = new Date();
      // A taken slug skips the row, and the next try has another suffix.
      const insertWithSlug = async (attempt: number): Promise<void> => {
        const inserted = await transaction
          .insert(authSchema.organizations)
          .values({
            id: organizationId,
            name: user.name,
            slug: slugCandidateOf(slugBase, attempt, Crypto.randomInt(SLUG_SUFFIXES)),
            personal: true,
            createdAt,
          })
          .onConflictDoNothing({ target: authSchema.organizations.slug })
          .returning({ id: authSchema.organizations.id });
        if (inserted.length > 0) return;
        if (attempt >= MAX_SLUG_ATTEMPTS) throw new Error(`No free slug for ${slugBase}.`);
        await insertWithSlug(attempt + 1);
      };
      await insertWithSlug(0);
      await transaction.insert(authSchema.members).values({
        id: newId("member"),
        organizationId,
        userId: user.id,
        role: "owner",
        createdAt,
      });
      // Inside the transaction: if the folder can't be made, the organization isn't either.
      await options.createSecretFolder(organizationId);
      created = true;
      // Sign-up can create a session before this runs, so it starts without an organization.
      await transaction
        .update(authSchema.sessions)
        .set({ activeOrganizationId: organizationId })
        .where(
          and(
            eq(authSchema.sessions.userId, user.id),
            isNull(authSchema.sessions.activeOrganizationId),
          ),
        );
      return organizationId;
    });
    if (created) await options.startTrial(decodeOrganizationId(personalOrganizationId));
    return personalOrganizationId;
  };

  const activeOrganizationFor = async (userId: string) => {
    const [user] = await database
      .select({
        name: authSchema.users.name,
        email: authSchema.users.email,
        lastActiveOrganizationId: authSchema.users.lastActiveOrganizationId,
        stillMember: authSchema.members.id,
      })
      .from(authSchema.users)
      .leftJoin(
        authSchema.members,
        and(
          eq(authSchema.members.userId, authSchema.users.id),
          eq(authSchema.members.organizationId, authSchema.users.lastActiveOrganizationId),
        ),
      )
      .where(eq(authSchema.users.id, userId));
    if (user === undefined) return null;
    const personalOrganizationId = await ensurePersonalOrganization({
      id: userId,
      name: user.name,
      email: user.email,
    });
    if (user.lastActiveOrganizationId !== null && user.stillMember !== null) {
      return user.lastActiveOrganizationId;
    }
    return personalOrganizationId;
  };

  const rememberActiveOrganization = async (userId: string, organizationId: string) => {
    if (!isOrganizationId(organizationId)) return;
    await database
      .update(authSchema.users)
      .set({ lastActiveOrganizationId: organizationId })
      .where(eq(authSchema.users.id, userId));
  };

  const keepPersonalPrivate = async (organizationId: string, message: string) => {
    if (await isPersonal(organizationId)) throw new APIError("FORBIDDEN", { message });
  };

  /** A team on Free is just its owner; on Team, each member takes one of the seats it pays for. */
  const keepWithinPlan = async (organizationId: string) => {
    if (!isOrganizationId(organizationId)) return;
    const message = await options.memberRefusal(organizationId);
    if (message === null) return;
    throw new APIError("PAYMENT_REQUIRED", { code: "member_limit_reached", message });
  };

  const invitedEmail = async (invitationId: InvitationId) => {
    const [pendingInvitation] = await database
      .select({ email: authSchema.invitations.email })
      .from(authSchema.invitations)
      .where(
        and(
          eq(authSchema.invitations.id, invitationId),
          eq(authSchema.invitations.status, "pending"),
          gt(authSchema.invitations.expiresAt, new Date()),
        ),
      )
      .limit(1);
    return pendingInvitation?.email.toLowerCase() ?? null;
  };

  /**
   * Better Auth only logs what `sendInvitationEmail` throws, so it leaves a failure here for
   * `afterCreateInvitation`, which gets the same object.
   */
  const unsentInvitations = new WeakSet<object>();

  const invitationKey = Buffer.from(
    Crypto.hkdfSync("sha256", options.secret, "", INVITATION_KEY_PURPOSE, 32),
  );
  /**
   * What only the invitation's email holds: the inviter sees the invitation's id, so the id alone
   * can't prove the address.
   */
  const invitationKeyOf = (invitationId: string) =>
    Crypto.createHmac("sha256", invitationKey).update(invitationId).digest("base64url");

  const signsUpFromInvitation = async (
    user: { email: string },
    invitationBody: Option.Option<{
      readonly invitationId: InvitationId;
      readonly invitationKey: string;
    }>,
  ) => {
    if (Option.isNone(invitationBody)) return false;
    const { invitationId, invitationKey: suppliedKey } = invitationBody.value;
    if (!sameSignature(suppliedKey, invitationKeyOf(invitationId))) return false;
    return (await invitedEmail(invitationId)) === user.email.toLowerCase();
  };

  const hasPassword = async (userId: string) => {
    const [credential] = await database
      .select({ id: authSchema.accounts.id })
      .from(authSchema.accounts)
      .where(
        and(
          eq(authSchema.accounts.userId, userId),
          eq(authSchema.accounts.providerId, "credential"),
        ),
      );
    return credential !== undefined;
  };

  const personNamed = async (userId: string) => {
    const [person] = await database
      .select({ name: authSchema.users.name, email: authSchema.users.email })
      .from(authSchema.users)
      .where(eq(authSchema.users.id, userId));
    return person ?? null;
  };

  /** Whether the person had another way to sign in before this account was linked. */
  const hasOtherAccount = async (userId: string, accountId: string) => {
    const [other] = await database
      .select({ id: authSchema.accounts.id })
      .from(authSchema.accounts)
      .where(and(eq(authSchema.accounts.userId, userId), ne(authSchema.accounts.id, accountId)));
    return other !== undefined;
  };

  /** Someone who links GitHub may give back push access to their teams' repositories. */
  const queueGitHubLinked = async (userId: string) => {
    if (!isUserId(userId)) return;
    await options.queueGitHubEvent(GitHubEvent.cases.GitHubLinked.make({ userId }));
  };

  const auth = betterAuth({
    secret: options.secret,
    baseURL: options.baseURL,
    trustedOrigins: [...options.trustedOrigins],
    database: drizzleAdapter(database, {
      provider: "pg",
      schema: authSchema,
      transaction: true,
    }),
    user: {
      ...table("users"),
      additionalFields: {
        lastActiveOrganizationId: { type: "string", required: false, input: false },
      },
      // Asking only emails a link. The link opens sbx's own page, whose request deletes what
      // the person has first and then the person (`deleteUser` below); Better Auth's own paths
      // would delete the user with their sandboxes still running, so they refuse.
      deleteUser: {
        enabled: true,
        deleteTokenExpiresIn: Duration.toSeconds(EMAIL_LINK_LIFETIME),
        sendDeleteAccountVerification: async ({ user, token }) => {
          await options.sendMail({
            to: user.email,
            ...(await deleteAccountEmail({
              appUrl,
              name: user.name,
              url: `${appUrl}/delete-account?${new URLSearchParams({ token }).toString()}`,
              expiresInHours: Duration.toHours(EMAIL_LINK_LIFETIME),
            })),
          });
        },
        beforeDelete: async () => {
          throw new APIError("FORBIDDEN", {
            message: "Delete your account from the link sbx emailed you.",
          });
        },
      },
    },
    session: table("sessions"),
    verification: table("verifications"),
    // A one-time token stands for the person's whole session, so only sbx's server makes and
    // redeems them (`auth.api`), never a request.
    disabledPaths: [
      "/one-time-token/generate",
      "/one-time-token/verify",
      // A refresh replaces both of GitHub's tokens, so only `githubTokenFor` asks for one.
      "/get-access-token",
      "/refresh-token",
      "/account-info",
      // The deletion link leads to sbx's page instead (`user.deleteUser`).
      "/delete-user/callback",
      // A team is left or deleted through sbx's API (`Organization.leaveTeam`, `deleteTeam`), which
      // keeps it an owner, deletes what goes with it, and deletes nothing still running.
      "/organization/leave",
      "/organization/delete",
      // Removing someone goes through sbx's API too (`Organization.removeMember`), which deletes
      // their sandboxes and agent accounts in the team with them.
      "/organization/remove-member",
    ],
    // On by default only when NODE_ENV is "production", which a Worker doesn't set. The counts
    // live in Postgres, since each isolate has memory of its own.
    rateLimit: {
      enabled: true,
      storage: "database",
      ...table("rate_limits"),
      // Every page asks for the session; counting those would write a row each time.
      customRules: { "/get-session": false },
    },
    advanced: {
      database: { generateId },
      // Cloudflare sets this header and replaces any value a client sends.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: Duration.toSeconds(EMAIL_LINK_LIFETIME),
      // Better Auth answers a repeat sign-up as if it were new, so nobody learns which addresses
      // have accounts; the address's owner hears about it by email instead.
      onExistingUserSignUp: async ({ user }) => {
        await answerRepeatSignUp(user);
      },
      // Covers a password added to an account that signed in only with GitHub, too.
      // Sessions go with `revokeSessionsOnPasswordReset`; the CLI's keys are sessions too, and
      // one made while someone else held the account must not outlive the reset.
      onPasswordReset: async ({ user }) => {
        await database
          .delete(authSchema.api_keys)
          .where(eq(authSchema.api_keys.referenceId, user.id));
        await options.sendNotice({
          to: user.email,
          ...(await passwordChangedEmail({ appUrl, name: user.name, at: new Date() })),
        });
      },
      // Resetting adds a password to an account that has none, so a person who signed up with
      // GitHub can sign in with a password too, once the link proves the address is theirs.
      sendResetPassword: async ({ user, url }) => {
        if (await hasPassword(user.id)) {
          await options.sendMail({
            to: user.email,
            ...(await resetPasswordEmail({
              appUrl,
              name: user.name,
              url,
              expiresInHours: Duration.toHours(EMAIL_LINK_LIFETIME),
            })),
          });
          return;
        }
        await options.sendMail({
          to: user.email,
          ...(await addPasswordEmail({
            appUrl,
            name: user.name,
            url,
            expiresInHours: Duration.toHours(EMAIL_LINK_LIFETIME),
          })),
        });
      },
    },
    socialProviders: {
      github: { ...githubOptions, enabled: githubApp !== null, getUserInfo: githubUserInfo },
    },
    account: {
      ...table("accounts"),
      encryptOAuthTokens: true,
      accountLinking: {
        // Linking from Settings → Profile may name a GitHub account with another address.
        allowDifferentEmails: true,
      },
    },
    emailVerification: {
      expiresIn: Duration.toSeconds(EMAIL_LINK_LIFETIME),
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        if (user.emailVerified) return;
        await options.sendMail({
          to: user.email,
          ...(await verifyEmail({
            appUrl,
            name: user.name,
            url,
            expiresInHours: Duration.toHours(EMAIL_LINK_LIFETIME),
          })),
        });
      },
    },
    // Security notices for what changes how someone gets in; each request has finished by now.
    hooks: {
      // Asking to delete the account takes the password, or a session made within Better Auth's
      // fresh age for someone without one, besides the emailed link.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/delete-user") return;
        const deletionRequest = Option.getOrUndefined(decodeDeletionRequest(ctx.body));
        // Better Auth would use the link up and then refuse; only sbx's page takes it.
        if (deletionRequest?.token !== undefined) {
          throw new APIError("BAD_REQUEST", {
            message: "Delete your account from the link sbx emailed you.",
          });
        }
        const session = await getSessionFromCtx(ctx);
        if (session === null) return;
        if (await hasPassword(session.user.id)) {
          // Better Auth checks a password only when it isn't empty.
          if ((deletionRequest?.password ?? "") !== "") return;
          throw new APIError("BAD_REQUEST", {
            code: "password_required",
            message: "Enter your password to delete your account.",
          });
        }
        const age = Date.now() - new Date(session.session.createdAt).getTime();
        if (age < ctx.context.sessionConfig.freshAge * 1000) return;
        throw new APIError("BAD_REQUEST", {
          code: "session_not_fresh",
          message: "Sign in again, then delete your account.",
        });
      }),
      after: createAuthMiddleware(async (ctx) => {
        const returned = ctx.context.returned;
        if (isAPIError(returned)) return;
        if (ctx.path === "/change-password") {
          const changed = decodeChangedPassword(returned);
          if (Option.isNone(changed)) return;
          await options.sendNotice({
            to: changed.value.user.email,
            ...(await passwordChangedEmail({
              appUrl,
              name: changed.value.user.name,
              at: new Date(),
            })),
          });
          return;
        }
        if (ctx.path !== "/api-key/create") return;
        const created = decodeCreatedApiKey(returned);
        if (Option.isNone(created)) return;
        const owner = await personNamed(created.value.referenceId);
        if (owner === null) return;
        await options.sendNotice({
          to: owner.email,
          ...(await apiKeyCreatedEmail({
            appUrl,
            name: owner.name,
            keyName: created.value.name ?? "unnamed",
            at: new Date(),
          })),
        });
      }),
    },
    databaseHooks: {
      account: {
        create: {
          // A GitHub sign-up's first account isn't a change; linking GitHub to an account is.
          after: async (account) => {
            if (account.providerId !== "github") return;
            await queueGitHubLinked(account.userId);
            if (!(await hasOtherAccount(account.userId, account.id))) return;
            const owner = await personNamed(account.userId);
            if (owner === null) return;
            await options.sendNotice({
              to: owner.email,
              ...(await gitHubLinkedEmail({
                appUrl,
                name: owner.name,
                at: new Date(),
              })),
            });
          },
        },
        update: {
          after: async (account) => {
            if (account.providerId === "github") await queueGitHubLinked(account.userId);
          },
        },
      },
      user: {
        create: {
          // The invitation link went to this address, so following it confirms the address.
          before: async (user, context) => {
            if (await signsUpFromInvitation(user, decodeInvitationBody(context?.body))) {
              return { data: { ...user, emailVerified: true } };
            }
            const allowlist = options.signUpAllowlist;
            if (allowlist.length > 0 && !allowlist.includes(user.email.toLowerCase())) {
              // Not 403: Better Auth answers a 403 from this hook with a made-up success, as for an
              // existing address, so the person would wait for a mail that never comes. The code
              // reaches GitHub's error page too (`error=sign_up_closed`).
              throw new APIError("UNPROCESSABLE_ENTITY", {
                code: "sign_up_closed",
                message: "Signing up here is by invitation only.",
              });
            }
            return undefined;
          },
          after: async (user) => {
            await ensurePersonalOrganization(user);
          },
        },
      },
      session: {
        create: {
          before: async (session) => ({
            data: { ...session, activeOrganizationId: await activeOrganizationFor(session.userId) },
          }),
        },
        update: {
          after: async (session) => {
            if (!Predicate.isString(session.activeOrganizationId)) return;
            await rememberActiveOrganization(session.userId, session.activeOrganizationId);
          },
        },
      },
    },
    plugins: [
      organization({
        creatorRole: "owner",
        invitationExpiresIn: Duration.toSeconds(INVITATION_LIFETIME),
        // A team is created by its paid Team checkout (`BillingPlan.syncSubscription`), never here.
        allowUserToCreateOrganization: false,
        // The plan limits members (`keepWithinPlan`), not Better Auth's default of 100.
        membershipLimit: Number.MAX_SAFE_INTEGER,
        organizationHooks: {
          beforeCreateInvitation: async ({ organization: invitingTo }) => {
            await keepPersonalPrivate(
              invitingTo.id,
              "A personal organization is just you. Create a team to invite people.",
            );
            await keepWithinPlan(invitingTo.id);
          },
          // An invitation whose email failed is taken back, or its person would show as invited.
          afterCreateInvitation: async ({ invitation }) => {
            if (!unsentInvitations.has(invitation)) return;
            await database
              .delete(authSchema.invitations)
              .where(eq(authSchema.invitations.id, invitation.id));
            throw new APIError("BAD_GATEWAY", {
              code: "invitation_email_failed",
              message: "Couldn't send the email. Check the address.",
            });
          },
          beforeAddMember: async ({ organization: joining }) => {
            await keepPersonalPrivate(joining.id, "A personal organization is just you.");
            await keepWithinPlan(joining.id);
          },
          // Accepting an invitation adds the member without `beforeAddMember`.
          beforeAcceptInvitation: async ({ organization: joining }) => {
            await keepWithinPlan(joining.id);
          },
          // A slug is changed only through sbx's API, which checks it (`Organization.changeSlug`).
          beforeUpdateOrganization: async ({ organization: changes }) => {
            if (changes.slug !== undefined) {
              throw new APIError("BAD_REQUEST", {
                message: "Change its slug in Settings → General.",
              });
            }
          },
          // Better Auth has written the team and its owner by now. A team without its secret folder
          // is undone, so the request fails and creating the team again starts clean.
          afterCreateOrganization: async ({ organization: created }) => {
            const organizationId = created.id;
            if (!isOrganizationId(organizationId)) return;
            try {
              await options.createSecretFolder(organizationId);
            } catch (cause) {
              await database.transaction(async (transaction) => {
                await transaction
                  .delete(authSchema.members)
                  .where(eq(authSchema.members.organizationId, organizationId));
                await transaction
                  .delete(authSchema.organizations)
                  .where(eq(authSchema.organizations.id, organizationId));
              });
              throw cause;
            }
          },
          // The removed person's sessions in that organization move to their personal one, and
          // its repositories are checked for someone left who can push to them.
          afterRemoveMember: async ({ user, organization: left }) => {
            if (!isOrganizationId(left.id)) return;
            await options.queueGitHubEvent(
              GitHubEvent.cases.MemberLeft.make({ organizationId: left.id }),
            );
            await database
              .update(authSchema.sessions)
              .set({ activeOrganizationId: await ensurePersonalOrganization(user) })
              .where(
                and(
                  eq(authSchema.sessions.userId, user.id),
                  eq(authSchema.sessions.activeOrganizationId, left.id),
                ),
              );
          },
        },
        sendInvitationEmail: async ({ email, organization: invitedTo, inviter, invitation }) => {
          const sent = await options.sendInvitation({
            to: email,
            ...(await invitationEmail({
              appUrl,
              inviterName: inviter.user.name,
              inviterEmail: inviter.user.email,
              organizationName: invitedTo.name,
              url: `${appUrl}/invitations/${invitation.id}?${new URLSearchParams({ key: invitationKeyOf(invitation.id) }).toString()}`,
              expiresInHours: Duration.toHours(INVITATION_LIFETIME),
            })),
          });
          if (!sent) unsentInvitations.add(invitation);
        },
        schema: {
          organization: {
            ...table("organizations"),
            additionalFields: {
              personal: { type: "boolean", required: false, defaultValue: false, input: false },
            },
          },
          member: table("members"),
          invitation: table("invitations"),
        },
      }),
      apiKey({
        enableSessionForAPIKeys: true,
        // Better Auth's default allows a key ten requests a day; sbx doesn't meter keys.
        rateLimit: { enabled: false },
        schema: { apikey: table("api_keys") },
      }),
      // The CLI's sign-in (RFC 8628): approved on /device, its bearer session makes an API key.
      deviceAuthorization({
        verificationUri: new URL("/device", options.baseURL).href,
        validateClient: (clientId) => clientId === CLI_CLIENT_ID,
        schema: { deviceCode: table("device_codes") },
      }),
      bearer(),
      oneTimeToken({
        expiresIn: 1,
        storeToken: "hashed",
        disableClientRequest: true,
        disableSetSessionCookie: true,
      }),
    ],
  });

  /** The person's role as Better Auth stored it; null when they aren't a member. */
  const roleIn = async (userId: UserId, organizationId: OrganizationId) => {
    const [organizationMember] = await database
      .select({ role: authSchema.members.role })
      .from(authSchema.members)
      .where(
        and(
          eq(authSchema.members.userId, userId),
          eq(authSchema.members.organizationId, organizationId),
        ),
      );
    return organizationMember?.role ?? null;
  };

  const isMember = async (userId: UserId, organizationId: OrganizationId) =>
    (await roleIn(userId, organizationId)) !== null;

  /** Who these headers sign in; null for no one, and for an API key Better Auth refuses. */
  const sessionOf = async (headers: Headers) => {
    try {
      return await auth.api.getSession({ headers });
    } catch (error) {
      // An unknown, revoked or expired key throws instead of answering no session.
      if (isAPIError(error) && (error.statusCode === 401 || error.statusCode === 403)) return null;
      throw error;
    }
  };

  /** A token for the person signed in with these headers, or null when no one is. */
  const oneTimeTokenFor = async (headers: Headers) => {
    if ((await auth.api.getSession({ headers })) === null) return null;
    const { token } = await auth.api.generateOneTimeToken({ headers });
    return token;
  };

  /** The person a token was made for, once; null when it is unknown, used or expired. */
  const userOfOneTimeToken = async (token: string) => {
    try {
      const { user } = await auth.api.verifyOneTimeToken({ body: { token } });
      return user.id;
    } catch (error) {
      // Better Auth answers an unknown, used or expired token with an API error.
      if (isAPIError(error)) return null;
      throw error;
    }
  };

  /**
   * Claims only sbx can make and read back, for one purpose: Better Auth's encrypted JWT, as for
   * its own cookie cache, with a key derived from the auth secret and the purpose.
   */
  const seal = (
    claims: Readonly<Record<string, string>>,
    purpose: string,
    lifetime: Duration.Duration,
  ) => symmetricEncodeJWT({ ...claims }, options.secret, purpose, Duration.toSeconds(lifetime));

  /** The claims, or null when the token was forged, changed or has expired. */
  const unseal = (token: string, purpose: string) =>
    symmetricDecodeJWT<Readonly<Record<string, string | number>>>(token, options.secret, purpose);

  /**
   * Better Auth's store of single-use values (`verifications`), for sbx's own one-time links, by
   * identifier. Better Auth makes reserving and consuming atomic.
   */
  const verifications = {
    // A reserved row never expires by itself, so one past its time is cleared first.
    reserve: async (identifier: string, lifetime: Duration.Duration) => {
      const { internalAdapter } = await auth.$context;
      const reserved = await internalAdapter.findVerificationValue(identifier);
      if (reserved !== null && reserved.expiresAt < new Date()) {
        await internalAdapter.deleteVerificationByIdentifier(identifier);
      }
      return internalAdapter.reserveVerificationValue({
        identifier,
        value: "",
        expiresAt: new Date(Date.now() + Duration.toMillis(lifetime)),
      });
    },
    create: async (identifier: string, value: string, lifetime: Duration.Duration) => {
      const { internalAdapter } = await auth.$context;
      await internalAdapter.createVerificationValue({
        identifier,
        value,
        expiresAt: new Date(Date.now() + Duration.toMillis(lifetime)),
      });
    },
    find: async (identifier: string) => {
      const { internalAdapter } = await auth.$context;
      const verification = await internalAdapter.findVerificationValue(identifier);
      if (verification === null || verification.expiresAt < new Date()) return null;
      return verification.value;
    },
    consume: async (identifier: string) => {
      const { internalAdapter } = await auth.$context;
      const verification = await internalAdapter.consumeVerificationValue(identifier);
      return verification?.value ?? null;
    },
    delete: async (identifier: string) => {
      const { internalAdapter } = await auth.$context;
      await internalAdapter.deleteVerificationByIdentifier(identifier);
    },
  };

  const githubAccountOf = async (userId: UserId) => {
    const [githubAccount] = await database
      .select({ id: authSchema.accounts.id })
      .from(authSchema.accounts)
      .where(
        and(eq(authSchema.accounts.userId, userId), eq(authSchema.accounts.providerId, "github")),
      );
    return githubAccount ?? null;
  };

  /** Whether GitHub's refresh token has run out (six months unused): the link can't be renewed. */
  const githubRefreshExpired = async (accountId: string) => {
    const [expired] = await database
      .select({ id: authSchema.accounts.id })
      .from(authSchema.accounts)
      .where(
        and(
          eq(authSchema.accounts.id, accountId),
          lte(authSchema.accounts.refreshTokenExpiresAt, new Date()),
        ),
      );
    return expired !== undefined;
  };

  /** Better Auth's answer, which renews a token that has expired; null when GitHub refused. */
  const readGitHubAccessToken = async (userId: UserId, accountId: string) => {
    try {
      const { accessToken } = await auth.api.getAccessToken({ body: { accountId, userId } });
      return accessToken;
    } catch (error) {
      // Better Auth answers a refresh GitHub refused, or couldn't be reached for, with an API error.
      if (isAPIError(error)) return null;
      throw error;
    }
  };

  /**
   * GitHub's renewal replaces both tokens, so a second one at once would lose the link. The lock is
   * Postgres's and never waits without end: one in the isolate's memory stays taken when workerd
   * cancels the request that holds it, and every later one for that person then hangs.
   */
  const renewGitHubToken = (userId: UserId, accountId: string) =>
    database.transaction(async (transaction) => {
      await transaction.execute(
        // oxlint-disable-next-line sbx/no-raw-sql -- Drizzle has no builder for a transaction's settings
        sql`select set_config('lock_timeout', ${GITHUB_RENEWAL_WAIT}, true), set_config('idle_in_transaction_session_timeout', ${GITHUB_RENEWAL_LIMIT}, true)`,
      );
      await transaction.execute(
        // oxlint-disable-next-line sbx/no-raw-sql -- a lock on the account's row would block Better Auth's own write of the renewed tokens, which runs on another connection
        sql`select pg_advisory_xact_lock(hashtext(${`github-token:${userId}`}))`,
      );
      return readGitHubAccessToken(userId, accountId);
    });

  // One renewal at a time in a request: each holds a connection and needs a second one, so several
  // at once could take the whole pool and wait for each other.
  let lastRenewal: Promise<string | null> = Promise.resolve(null);

  /** A user token that works now, renewed when it is about to expire; null when refused. */
  const githubAccessToken = async (userId: UserId, accountId: string) => {
    const [expiring] = await database
      .select({ id: authSchema.accounts.id })
      .from(authSchema.accounts)
      .where(
        and(
          eq(authSchema.accounts.id, accountId),
          lte(
            authSchema.accounts.accessTokenExpiresAt,
            new Date(Date.now() + Duration.toMillis(GITHUB_RENEWAL_MARGIN)),
          ),
        ),
      );
    if (expiring === undefined) return readGitHubAccessToken(userId, accountId);
    const renew = () => renewGitHubToken(userId, accountId);
    lastRenewal = lastRenewal.then(renew, renew);
    return lastRenewal;
  };

  /** The organization's member who linked this GitHub account; null when no member did. */
  const memberOfGitHubUser = async (githubUserId: number, organizationId: OrganizationId) => {
    const [linkedMember] = await database
      .select({ userId: authSchema.members.userId })
      .from(authSchema.accounts)
      .innerJoin(
        authSchema.members,
        and(
          eq(authSchema.members.userId, authSchema.accounts.userId),
          eq(authSchema.members.organizationId, organizationId),
        ),
      )
      .where(
        and(
          eq(authSchema.accounts.providerId, "github"),
          eq(authSchema.accounts.accountId, String(githubUserId)),
        ),
      );
    return linkedMember?.userId ?? null;
  };

  /** Revoked tokens are dropped, and the refresh token counts as run out: a broken link. */
  const breakGitHubLink = async (githubUserId: number) => {
    const now = new Date();
    await database
      .update(authSchema.accounts)
      .set({
        accessToken: null,
        refreshToken: null,
        accessTokenExpiresAt: now,
        refreshTokenExpiresAt: now,
      })
      .where(
        and(
          eq(authSchema.accounts.providerId, "github"),
          eq(authSchema.accounts.accountId, String(githubUserId)),
        ),
      );
  };

  /** Whose deletion link this token is; null when it is unknown or has expired. */
  const deletionTokenOwner = async (token: string) => {
    const { internalAdapter } = await auth.$context;
    const verification = await internalAdapter.findVerificationValue(deletionIdentifierOf(token));
    if (verification === null || verification.expiresAt < new Date()) return null;
    return verification.value;
  };

  /**
   * Deletes the person with their link, sign-ins and keys in one transaction: the user row takes
   * their sessions, accounts, memberships and agent accounts with it. The link stays good until
   * then, so a request cut off before this finishes can be sent again. False when the link isn't
   * theirs.
   */
  const deleteUser = async (userId: UserId, token: string) =>
    database.transaction(async (transaction) => {
      const [verification] = await transaction
        .delete(authSchema.verifications)
        .where(
          and(
            eq(authSchema.verifications.identifier, deletionIdentifierOf(token)),
            eq(authSchema.verifications.value, userId),
            gt(authSchema.verifications.expiresAt, new Date()),
          ),
        )
        .returning({ id: authSchema.verifications.id });
      if (verification === undefined) return false;
      await transaction
        .delete(authSchema.api_keys)
        .where(eq(authSchema.api_keys.referenceId, userId));
      // Other links Better Auth made for them (a password reset's) name them by id.
      await transaction
        .delete(authSchema.verifications)
        .where(eq(authSchema.verifications.value, userId));
      await transaction.delete(authSchema.users).where(eq(authSchema.users.id, userId));
      return true;
    });

  const answerRepeatSignUp: (user: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly emailVerified: boolean;
  }) => Promise<void> = async (user) => {
    if (!user.emailVerified) {
      await auth.api.sendVerificationEmail({ body: { email: user.email, callbackURL: "/" } });
      return;
    }
    if (!(await hasPassword(user.id))) {
      await auth.api.requestPasswordReset({
        body: { email: user.email, redirectTo: "/reset-password" },
      });
      return;
    }
    await options.sendMail({
      to: user.email,
      ...(await existingAccountEmail({ appUrl, name: user.name })),
    });
  };

  return {
    auth,
    sessionOf,
    githubAccountOf,
    githubRefreshExpired,
    githubAccessToken,
    breakGitHubLink,
    memberOfGitHubUser,
    activeOrganizationFor,
    isMember,
    roleIn,
    oneTimeTokenFor,
    userOfOneTimeToken,
    seal,
    unseal,
    verifications,
    deletionTokenOwner,
    deleteUser,
  };
};

/**
 * The service names what sbx uses instead of Better Auth's inferred type: that type
 * refers to Better Auth's and zod's internal modules, which this package's declaration
 * output can't name.
 */
export class Auth extends Context.Service<
  Auth,
  {
    /** Better Auth's HTTP handler for the request running now, over that request's own pool. */
    readonly handler: Effect.Effect<(request: Request) => Promise<Response>>;
    /** The session these headers carry, a cookie's or an API key's; null for none or a refused key. */
    readonly session: (headers: Headers) => Effect.Effect<AuthSession | null>;
    /** The organization to fall back on: the last the person used, else their personal one. */
    readonly activeOrganizationFor: (userId: UserId) => Effect.Effect<OrganizationId | null>;
    /** The person's highest role in the organization; null when they aren't its member. */
    readonly roleIn: (
      userId: UserId,
      organizationId: OrganizationId,
    ) => Effect.Effect<OrganizationRole | null>;
    /** A one-time token for the session these headers carry; null when they carry none. */
    readonly oneTimeTokenFor: (headers: Headers) => Effect.Effect<string | null>;
    /** Who a one-time token was made for, using it up; null when it is unknown or used. */
    readonly userOfOneTimeToken: (token: string) => Effect.Effect<string | null>;
    /** Claims signed and encrypted with sbx's secret for one purpose, readable until they expire. */
    readonly seal: (
      claims: Readonly<Record<string, string>>,
      purpose: string,
      lifetime: Duration.Duration,
    ) => Effect.Effect<string>;
    /** What `seal` sealed for this purpose; null when it is another's, tampered with or expired. */
    readonly unseal: (
      token: string,
      purpose: string,
    ) => Effect.Effect<Readonly<Record<string, string | number>> | null>;
    /** The person's GitHub user token, renewed when it has expired; one renewal at a time each. */
    readonly githubTokenFor: (
      userId: UserId,
    ) => Effect.Effect<Redacted.Redacted, GitHubNotLinked | GitHubLinkBroken>;
    /** For the GitHub user who revoked sbx's App; nothing when no one has linked them. */
    readonly breakGitHubLink: (githubUserId: number) => Effect.Effect<void>;
    readonly memberOfGitHubUser: (
      githubUserId: number,
      organizationId: OrganizationId,
    ) => Effect.Effect<UserId | null>;
    /** Who these headers sign in: a session's cookie or an API key; none for no one. */
    readonly personOf: (headers: Headers) => Effect.Effect<Option.Option<UserId>>;
    /** Whether the person is a member of the organization now, asked of the database each time. */
    readonly isMember: (userId: UserId, organizationId: OrganizationId) => Effect.Effect<boolean>;
    /** Single-use values by identifier, in Better Auth's `verifications`; one past its time is none. */
    readonly verifications: {
      /** True for the one caller that made it; false while it is already there. */
      readonly reserve: (identifier: string, lifetime: Duration.Duration) => Effect.Effect<boolean>;
      readonly create: (
        identifier: string,
        value: string,
        lifetime: Duration.Duration,
      ) => Effect.Effect<void>;
      readonly find: (identifier: string) => Effect.Effect<string | null>;
      /** Its value, once: only the first caller gets it. */
      readonly consume: (identifier: string) => Effect.Effect<string | null>;
      readonly delete: (identifier: string) => Effect.Effect<void>;
    };
    /** The person a deletion link was sent to; null when it is unknown or has expired. */
    readonly deletionTokenOwner: (token: string) => Effect.Effect<string | null>;
    /** Deletes the person once sbx has deleted what they have; false when the link isn't theirs. */
    readonly deleteUser: (userId: UserId, token: string) => Effect.Effect<boolean>;
  }
>()("@sbx/server/auth/Auth", {
  make: Effect.gen(function* () {
    const config = yield* ServerConfig;
    const mailer = yield* Mailer;
    const secretStore = yield* SecretStore;
    const githubRest = yield* GitHubRest;
    const billingPlan = yield* BillingPlan;
    const outbox = yield* Outbox;
    const context = yield* Effect.context();
    const authOptions = {
      secret: Redacted.value(config.authSecret),
      baseURL: config.authUrl.href,
      trustedOrigins: config.authTrustedOrigins,
      sendMail: (mail: Mail) => Effect.runPromiseWith(context)(mailer.send(mail)),
      sendNotice: (mail: Mail) =>
        Effect.runPromiseWith(context)(
          mailer
            .send(mail)
            .pipe(
              Effect.catchTag("MailError", (mailError) =>
                Effect.logWarning("A security notice wasn't sent", mailError),
              ),
            ),
        ),
      sendInvitation: (mail: Mail) =>
        Effect.runPromiseWith(context)(
          mailer.send(mail).pipe(
            Effect.as(true),
            Effect.catchTag("MailError", (mailError) =>
              Effect.logWarning("An invitation wasn't sent", mailError).pipe(Effect.as(false)),
            ),
          ),
        ),
      createSecretFolder: (organizationId: OrganizationId) =>
        Effect.runPromiseWith(context)(
          secretStore.createFolder(organizationSecretPath(organizationId)).pipe(Effect.orDie),
        ),
      signUpAllowlist: config.signUpAllowlist,
      githubApp: Option.map(config.githubApp, (app) => ({
        clientId: app.clientId,
        clientSecret: Redacted.value(app.clientSecret),
      })),
      verifiedGitHubAddresses: (accessToken: string) =>
        Effect.runPromiseWith(context)(
          githubRest.emailAddresses(Redacted.make(accessToken)).pipe(
            Effect.map((emailAddresses) =>
              emailAddresses
                .filter((emailAddress) => emailAddress.verified)
                .toSorted((first, second) => Number(second.primary) - Number(first.primary))
                .map((emailAddress) => emailAddress.email),
            ),
            Effect.orDie,
          ),
        ),
    };
    // Better Auth's Drizzle adapter awaits Drizzle's query builders as promises, and the
    // Effect driver's builders are Effects, so Better Auth gets its own node-postgres pool on the
    // same database: the request's, as a socket can't outlive the request that opened it.
    const instances = new WeakMap<Pg.Pool, ReturnType<typeof makeAuth>>();
    const instanceForRequest = Effect.gen(function* () {
      const authPool = yield* invocationAuthPool;
      const existing = instances.get(authPool);
      if (existing !== undefined) return existing;
      // The plan is read on this invocation's connections, which the layer's context doesn't have.
      const invocationContext = yield* Effect.context();
      const instance = makeAuth({
        ...authOptions,
        database: drizzle({ client: authPool }),
        memberRefusal: (organizationId: OrganizationId) =>
          Effect.runPromiseWith(invocationContext)(billingPlan.memberRefusal(organizationId)),
        startTrial: (organizationId: OrganizationId) =>
          Effect.runPromiseWith(invocationContext)(
            billingPlan
              .queueTrial(organizationId)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logError("A trial wasn't queued", { organizationId, cause }),
                ),
              ),
          ),
        queueGitHubEvent: (gitHubEvent: GitHubEvent) =>
          Effect.runPromiseWith(invocationContext)(
            outbox
              .enqueue(GitHubApplyJob, {
                queue: githubKeyOf(gitHubEvent),
                deduplicationKey: `${gitHubEvent._tag}:${newId("check")}`,
                organizationId: null,
                payload: GitHubApply.make({ gitHubEvent }),
              })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logError("A GitHub event wasn't queued", { gitHubEvent, cause }),
                ),
              ),
          ),
      });
      instances.set(authPool, instance);
      return instance;
    });

    const githubTokenFor = Effect.fn("Auth.githubTokenFor")(function* (userId: UserId) {
      const { githubAccountOf, githubRefreshExpired, githubAccessToken } =
        yield* instanceForRequest;
      const githubAccount = yield* betterAuthCall(() => githubAccountOf(userId));
      if (githubAccount === null) {
        return yield* new GitHubNotLinked({ message: "Link your GitHub account first." });
      }
      const broken = new GitHubLinkBroken({
        message: "GitHub no longer accepts your link to sbx. Sign in with GitHub again.",
      });
      if (yield* betterAuthCall(() => githubRefreshExpired(githubAccount.id))) {
        return yield* broken;
      }
      const accessToken = yield* betterAuthCall(() => githubAccessToken(userId, githubAccount.id));
      if (accessToken === null || accessToken === "") return yield* broken;
      return Redacted.make(accessToken);
    });

    /** One of Better Auth's reads, for the request running now. */
    const call = <A>(read: (instance: ReturnType<typeof makeAuth>) => Promise<A>) =>
      Effect.flatMap(instanceForRequest, (instance) => betterAuthCall(() => read(instance)));

    return {
      handler: Effect.map(instanceForRequest, (instance) => instance.auth.handler),
      session: (headers) => call((instance) => instance.sessionOf(headers)),
      activeOrganizationFor: (userId) => call((instance) => instance.activeOrganizationFor(userId)),
      roleIn: (userId, organizationId) =>
        call((instance) => instance.roleIn(userId, organizationId)).pipe(
          Effect.map((storedRole) => {
            if (storedRole === null) return null;
            return roleOf(storedRole);
          }),
        ),
      oneTimeTokenFor: (headers) => call((instance) => instance.oneTimeTokenFor(headers)),
      userOfOneTimeToken: (token) => call((instance) => instance.userOfOneTimeToken(token)),
      seal: (claims, purpose, lifetime) =>
        call((instance) => instance.seal(claims, purpose, lifetime)),
      unseal: (token, purpose) => call((instance) => instance.unseal(token, purpose)),
      verifications: {
        reserve: (identifier, lifetime) =>
          call((instance) => instance.verifications.reserve(identifier, lifetime)),
        create: (identifier, value, lifetime) =>
          call((instance) => instance.verifications.create(identifier, value, lifetime)),
        find: (identifier) => call((instance) => instance.verifications.find(identifier)),
        consume: (identifier) => call((instance) => instance.verifications.consume(identifier)),
        delete: (identifier) => call((instance) => instance.verifications.delete(identifier)),
      },
      deletionTokenOwner: (token) => call((instance) => instance.deletionTokenOwner(token)),
      deleteUser: (userId, token) => call((instance) => instance.deleteUser(userId, token)),
      githubTokenFor,
      breakGitHubLink: Effect.fn("Auth.breakGitHubLink")(function* (githubUserId) {
        const { breakGitHubLink } = yield* instanceForRequest;
        yield* betterAuthCall(() => breakGitHubLink(githubUserId));
      }),
      memberOfGitHubUser: Effect.fn("Auth.memberOfGitHubUser")(
        function* (githubUserId, organizationId) {
          const { memberOfGitHubUser } = yield* instanceForRequest;
          const userId = yield* betterAuthCall(() =>
            memberOfGitHubUser(githubUserId, organizationId),
          );
          if (userId === null) return null;
          return yield* Schema.decodeEffect(UserId)(userId).pipe(Effect.orDie);
        },
      ),
      personOf: Effect.fn("Auth.personOf")(function* (headers) {
        const authSession = yield* call((instance) => instance.sessionOf(headers));
        const userId = authSession?.user.id;
        if (!isUserId(userId)) return Option.none<UserId>();
        return Option.some(userId);
      }),
      isMember: (userId, organizationId) =>
        call((instance) => instance.isMember(userId, organizationId)),
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(GitHubRest.layer),
    Layer.provide(BillingPlan.layer),
    Layer.provide(Outbox.layer),
    Layer.provide(Mailer.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(ServerConfig.layer),
  );
}
