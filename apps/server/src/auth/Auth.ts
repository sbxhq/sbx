import { apiKey } from "@better-auth/api-key";
import { betterAuth, type OAuth2Tokens } from "better-auth";
import { APIError, isAPIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { symmetricDecodeJWT, symmetricEncodeJWT } from "better-auth/crypto";
import { bearer } from "better-auth/plugins/bearer";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { oneTimeToken } from "better-auth/plugins/one-time-token";
import { organization } from "better-auth/plugins/organization";
import { github } from "better-auth/social-providers";
import { and, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as RcMap from "effect/RcMap";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Pg from "pg";

import {
  CLI_CLIENT_ID,
  GitHubLinkBroken,
  GitHubNotLinked,
  InvitationId,
  newId,
  OrganizationId,
  UserId,
} from "@sbx/contract";

import * as authSchema from "./schema.ts";
import { type Mail, Mailer } from "../email/Mailer.ts";
import { GitHubRest } from "../github/GitHubRest.ts";
import { organizationSecretPath } from "../secret/fields.ts";
import { SecretStore } from "../secret/SecretStore.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { BetterAuthCallFailed } from "./errors.ts";
import { invocationAuthPool } from "../database/InvocationDatabase.ts";

/** The invitation a sign-up names in its request body, which Better Auth leaves untyped. */
const decodeInvitationBody = Schema.decodeUnknownOption(
  Schema.Struct({ invitationId: InvitationId }),
);
const isOrganizationId = Schema.is(OrganizationId);
const decodeOrganizationId = Schema.decodeSync(OrganizationId);

const table = (name: keyof typeof authSchema) => ({ modelName: name });

const betterAuthCall = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new BetterAuthCallFailed({ cause }) }).pipe(
    Effect.orDie,
  );

const idPrefixes: Partial<Record<string, string>> = {
  apikey: "api_key",
  deviceCode: "device_code",
};

const generateId = ({ model }: { readonly model: string }) =>
  newId(idPrefixes[model] ?? model.replaceAll("-", "_"));

export interface AuthSession {
  readonly user: { readonly id: string; readonly name: string; readonly email: string };
  readonly session: { readonly activeOrganizationId?: string | null | undefined };
}

const makeAuth = (options: {
  readonly database: ReturnType<typeof drizzle>;
  readonly secret: string;
  readonly baseURL: string;
  readonly sendMail: (mail: Mail) => Promise<void>;
  readonly createSecretFolder: (organizationId: OrganizationId) => Promise<void>;
  readonly githubApp: Option.Option<{ readonly clientId: string; readonly clientSecret: string }>;
  /** The addresses GitHub has verified for the token's user, the primary one first. */
  readonly verifiedGitHubAddresses: (accessToken: string) => Promise<ReadonlyArray<string>>;
}) => {
  const { database } = options;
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
    const taken = new Set(people.map((person) => person.email.toLowerCase()));
    return addresses.find((address) => taken.has(address.toLowerCase()));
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
  const ensurePersonalOrganization = (user: { id: string; name: string }) =>
    database.transaction(async (transaction) => {
      await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${user.id}))`);
      const [personalMembership] = await transaction
        .select({ organizationId: authSchema.members.organizationId })
        .from(authSchema.members)
        .innerJoin(
          authSchema.organizations,
          eq(authSchema.organizations.id, authSchema.members.organizationId),
        )
        .where(
          and(eq(authSchema.members.userId, user.id), eq(authSchema.organizations.personal, true)),
        )
        .limit(1);
      if (personalMembership !== undefined) return personalMembership.organizationId;
      const organizationId = decodeOrganizationId(newId("organization"));
      const createdAt = new Date();
      await transaction.insert(authSchema.organizations).values({
        id: organizationId,
        name: user.name,
        slug: organizationId,
        personal: true,
        createdAt,
      });
      await transaction.insert(authSchema.members).values({
        id: newId("member"),
        organizationId,
        userId: user.id,
        role: "owner",
        createdAt,
      });
      // Inside the transaction: if the folder can't be made, the organization isn't either.
      await options.createSecretFolder(organizationId);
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

  const activeOrganizationFor = async (userId: string) => {
    const [user] = await database
      .select({
        name: authSchema.users.name,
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
    });
    if (user.lastActiveOrganizationId !== null && user.stillMember !== null) {
      return user.lastActiveOrganizationId;
    }
    return personalOrganizationId;
  };

  const createTeam = async (headers: Headers, name: string) => {
    const team = await auth.api.createOrganization({
      headers,
      body: { name, slug: newId("organization") },
    });
    return { id: decodeOrganizationId(team.id), name: team.name };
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

  const signsUpFromInvitation = async (
    user: { email: string },
    invitationBody: Option.Option<{ readonly invitationId: InvitationId }>,
  ) => {
    if (Option.isNone(invitationBody)) return false;
    return (await invitedEmail(invitationBody.value.invitationId)) === user.email.toLowerCase();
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

  const auth = betterAuth({
    secret: options.secret,
    baseURL: options.baseURL,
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
    ],
    advanced: { database: { generateId } },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      // Better Auth answers a repeat sign-up as if it were new, so nobody learns which addresses
      // have accounts; the address's owner hears about it by email instead.
      onExistingUserSignUp: async ({ user }) => {
        await answerRepeatSignUp(user);
      },
      // Resetting adds a password to an account that has none, so a person who signed up with
      // GitHub can sign in with a password too, once the link proves the address is theirs.
      sendResetPassword: async ({ user, url }) => {
        if (await hasPassword(user.id)) {
          await options.sendMail({
            to: user.email,
            subject: "Reset your sbx password",
            text: `Hi ${user.name},\n\nto choose a new password for sbx, open this link within an hour:\n\n${url}\n\nIf you didn't ask for this, ignore this email; your password stays as it is.\n`,
          });
          return;
        }
        await options.sendMail({
          to: user.email,
          subject: "Add a password to your sbx account",
          text: `Hi ${user.name},\n\nyour sbx account signs in with GitHub. To sign in with this address and a password as well, open this link within an hour and choose one:\n\n${url}\n\nIf you didn't ask for this, ignore this email; nothing changes.\n`,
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
        // Linking from Settings → Account may name a GitHub account with another address.
        allowDifferentEmails: true,
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        if (user.emailVerified) return;
        await options.sendMail({
          to: user.email,
          subject: "Confirm your email for sbx",
          text: `Hi ${user.name},\n\nconfirm your email address for sbx by opening this link:\n\n${url}\n`,
        });
      },
    },
    databaseHooks: {
      user: {
        create: {
          // The invitation link went to this address, so following it confirms the address.
          before: async (user, context) => {
            if (!(await signsUpFromInvitation(user, decodeInvitationBody(context?.body)))) {
              return undefined;
            }
            return { data: { ...user, emailVerified: true } };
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
        organizationHooks: {
          beforeCreateInvitation: async ({ organization: invitingTo }) => {
            await keepPersonalPrivate(
              invitingTo.id,
              "A personal organization is just you. Create a team to invite people.",
            );
          },
          beforeAddMember: async ({ organization: joining }) => {
            await keepPersonalPrivate(joining.id, "A personal organization is just you.");
          },
          beforeDeleteOrganization: async ({ organization: deleting }) => {
            await keepPersonalPrivate(deleting.id, "A personal organization can't be deleted.");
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
          // The removed person's sessions in that organization move to their personal one.
          afterRemoveMember: async ({ user, organization: left }) => {
            if (!isOrganizationId(left.id)) return;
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
        sendInvitationEmail: ({ email, organization: invitedTo, inviter, invitation }) =>
          options.sendMail({
            to: email,
            subject: `${inviter.user.name} invited you to ${invitedTo.name} on sbx`,
            text:
              `${inviter.user.name} invited you to join ${invitedTo.name} on sbx.\n\n` +
              `Sign up or sign in with this email address, then accept the invitation:\n\n` +
              `${options.baseURL}/invitations/${invitation.id}\n`,
          }),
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

  const isMember = async (userId: UserId, organizationId: OrganizationId) => {
    const [organizationMember] = await database
      .select({ id: authSchema.members.id })
      .from(authSchema.members)
      .where(
        and(
          eq(authSchema.members.userId, userId),
          eq(authSchema.members.organizationId, organizationId),
        ),
      );
    return organizationMember !== undefined;
  };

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

  /** A user token that works now, renewed by Better Auth when it has expired; null when refused. */
  const githubAccessToken = async (userId: UserId, accountId: string) => {
    try {
      const { accessToken } = await auth.api.getAccessToken({ body: { accountId, userId } });
      return accessToken;
    } catch (error) {
      // Better Auth answers a refresh GitHub refused, or couldn't be reached for, with an API error.
      if (isAPIError(error)) return null;
      throw error;
    }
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
    const origin = new URL(options.baseURL).origin;
    await options.sendMail({
      to: user.email,
      subject: "You already have an sbx account",
      text: `Hi ${user.name},\n\nsomeone tried to sign up for sbx with this address, which already has an account. Sign in here:\n\n${origin}/sign-in\n\nForgot your password? Choose a new one here:\n\n${origin}/forgot-password\n\nIf it wasn't you, ignore this email; nothing changed.\n`,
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
    createTeam,
    isMember,
    oneTimeTokenFor,
    userOfOneTimeToken,
    seal,
    unseal,
  };
};

/** Better Auth on this request's own node-postgres pool. */
export interface RequestAuth {
  readonly handler: (request: Request) => Promise<Response>;
  readonly session: (headers: Headers) => Promise<AuthSession | null>;
  readonly activeOrganizationFor: (userId: string) => Promise<OrganizationId | null>;
  readonly createTeam: (
    headers: Headers,
    name: string,
  ) => Promise<{ readonly id: OrganizationId; readonly name: string }>;
  readonly isMember: (userId: UserId, organizationId: OrganizationId) => Promise<boolean>;
  readonly oneTimeTokenFor: (headers: Headers) => Promise<string | null>;
  readonly userOfOneTimeToken: (token: string) => Promise<string | null>;
  readonly seal: (
    claims: Readonly<Record<string, string>>,
    purpose: string,
    lifetime: Duration.Duration,
  ) => Promise<string>;
  readonly unseal: (
    token: string,
    purpose: string,
  ) => Promise<Readonly<Record<string, string | number>> | null>;
}

/**
 * The service names what sbx uses instead of Better Auth's inferred type: that type
 * refers to Better Auth's and zod's internal modules, which this package's declaration
 * output can't name.
 */
export class Auth extends Context.Service<
  Auth,
  {
    /** Better Auth for the request or job running now, over its own pool. */
    readonly forRequest: Effect.Effect<RequestAuth>;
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
  }
>()("@sbx/server/auth/Auth", {
  make: Effect.gen(function* () {
    const config = yield* ServerConfig;
    const mailer = yield* Mailer;
    const secretStore = yield* SecretStore;
    const githubRest = yield* GitHubRest;
    const context = yield* Effect.context();
    const authOptions = {
      secret: Redacted.value(config.authSecret),
      baseURL: config.authUrl.href,
      sendMail: (mail: Mail) => Effect.runPromiseWith(context)(mailer.send(mail)),
      createSecretFolder: (organizationId: OrganizationId) =>
        Effect.runPromiseWith(context)(
          secretStore.createFolder(organizationSecretPath(organizationId)).pipe(Effect.orDie),
        ),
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
    const instanceForRequest = Effect.map(invocationAuthPool, (authPool) => {
      const existing = instances.get(authPool);
      if (existing !== undefined) return existing;
      const instance = makeAuth({ ...authOptions, database: drizzle({ client: authPool }) });
      instances.set(authPool, instance);
      return instance;
    });
    const forRequest = Effect.map(instanceForRequest, (instance): RequestAuth => ({
      handler: instance.auth.handler,
      session: instance.sessionOf,
      activeOrganizationFor: instance.activeOrganizationFor,
      createTeam: instance.createTeam,
      isMember: instance.isMember,
      oneTimeTokenFor: instance.oneTimeTokenFor,
      userOfOneTimeToken: instance.userOfOneTimeToken,
      seal: instance.seal,
      unseal: instance.unseal,
    }));

    const readGitHubToken = Effect.fn("Auth.readGitHubToken")(function* (userId: UserId) {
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

    // GitHub's refresh replaces both tokens, so a second refresh at once would lose the link.
    const githubTokenLocks = yield* RcMap.make<UserId, Semaphore.Semaphore, never, never>({
      lookup: () => Semaphore.make(1),
      idleTimeToLive: Duration.minutes(1),
    });
    const githubTokenFor = (userId: UserId) =>
      RcMap.get(githubTokenLocks, userId).pipe(
        Effect.flatMap((lock) => lock.withPermits(1)(readGitHubToken(userId))),
        Effect.scoped,
      );
    return {
      forRequest,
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
    };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(GitHubRest.layer),
    Layer.provide(Mailer.layer),
    Layer.provide(SecretStore.layer),
    Layer.provide(ServerConfig.layer),
  );
}
