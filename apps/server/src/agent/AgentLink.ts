import { agentLinkEmail } from "@sbx/email";
import {
  AgentAccountId,
  type AgentLinkId,
  AgentLinkNotFound,
  type AgentVendorId,
  type OrganizationId,
  type UserId,
} from "@sbx/contract";
import { and, eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Crypto from "node:crypto";

import { Auth } from "../auth/Auth.ts";
import { members, organizations } from "../auth/schema.ts";
import { Database } from "../database/Database.ts";
import { MailError, Mailer } from "../email/Mailer.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { agentRunnerOf } from "./runner/agentRunnerOf.ts";
import { agentAccounts, agentLinks } from "./schema.ts";

/** How long a link works, and how long before the same address can get another. */
const LINK_LIFETIME = Duration.hours(24);

/** The link's secret is only in the email; Better Auth's verifications keep its hash. */
const linkIdentifierOf = (token: string) =>
  `agent-link:${Crypto.createHash("sha256").update(token).digest("hex")}`;

/** Reserved for a day once an address got a link, so it gets at most one a day. */
const sentIdentifierOf = (agentAccountId: AgentAccountId, email: string) =>
  `agent-link-sent:${agentAccountId}:${email}`;

/** What a link's verification holds: whose account it is for, and the address. */
const LinkClaims = Schema.fromJsonString(
  Schema.Struct({ agentAccountId: AgentAccountId, email: Schema.String }),
);
const encodeLinkClaims = Schema.encodeSync(LinkClaims);
const decodeLinkClaims = Schema.decodeUnknownOption(LinkClaims);

const detailsOf = (pending: {
  readonly email: string;
  readonly vendorId: AgentVendorId;
  readonly organizationName: string;
}) => ({
  email: pending.email,
  vendorName: agentRunnerOf(pending.vendorId).name,
  organizationName: pending.organizationName,
});

const NOT_FOUND = "This link expired or was used";

/**
 * Links an email at a vendor to a member, for a vendor whose sessions say who started them: a
 * session from an address no member has gets that address an email with a link, and the member
 * who opens it runs that address's sessions from then on.
 */
export class AgentLink extends Context.Service<AgentLink>()("@sbx/server/agent/AgentLink", {
  make: Effect.gen(function* () {
    const database = yield* Database;
    const mailer = yield* Mailer;
    const auth = yield* Auth;
    const { authUrl } = yield* ServerConfig;

    const { verifications } = auth;

    /** The member who linked the email, while still in the organization. */
    const memberOf = Effect.fn("AgentLink.memberOf")(function* (
      agentAccountId: AgentAccountId,
      email: string,
    ) {
      const [linked] = yield* database
        .select({ userId: agentLinks.userId })
        .from(agentLinks)
        .innerJoin(
          members,
          and(
            eq(members.organizationId, agentLinks.organizationId),
            eq(members.userId, agentLinks.userId),
          ),
        )
        .where(
          and(
            eq(agentLinks.agentAccountId, agentAccountId),
            eq(agentLinks.email, email.toLowerCase()),
          ),
        )
        .pipe(Effect.orDie);
      return linked?.userId ?? null;
    });

    /**
     * Emails the address a link, unless it got one in the last day. False when the email couldn't
     * be sent; the next session tries again.
     */
    const offer = Effect.fn("AgentLink.offer")(function* (
      jobAccount: {
        readonly id: AgentAccountId;
        readonly organizationId: OrganizationId;
        readonly vendorId: AgentVendorId;
      },
      email: string,
    ) {
      const address = email.toLowerCase();
      const sentIdentifier = sentIdentifierOf(jobAccount.id, address);
      const reserved = yield* verifications.reserve(sentIdentifier, LINK_LIFETIME);
      if (!reserved) return true;
      const token = Crypto.randomBytes(32).toString("base64url");
      const linkIdentifier = linkIdentifierOf(token);
      yield* verifications.create(
        linkIdentifier,
        encodeLinkClaims({ agentAccountId: jobAccount.id, email: address }),
        LINK_LIFETIME,
      );
      const [organization] = yield* database
        .select({ name: organizations.name })
        .from(agentAccounts)
        .innerJoin(organizations, eq(organizations.id, agentAccounts.organizationId))
        .where(eq(agentAccounts.id, jobAccount.id))
        .pipe(Effect.orDie);
      const appUrl = authUrl.origin;
      return yield* Effect.tryPromise({
        try: () =>
          agentLinkEmail({
            appUrl,
            vendorName: agentRunnerOf(jobAccount.vendorId).name,
            email: address,
            organizationName: organization?.name ?? "Your team",
            url: `${appUrl}/agent-links/${token}`,
            expiresInHours: Duration.toHours(LINK_LIFETIME),
          }),
        catch: (cause) => new MailError({ cause }),
      }).pipe(
        Effect.flatMap((rendered) => mailer.send({ to: address, ...rendered })),
        Effect.andThen(Effect.logInfo("Emailed an agent link", { agentAccountId: jobAccount.id })),
        Effect.as(true),
        Effect.catchTag("MailError", (mailError) =>
          Effect.logWarning("An agent link wasn't sent", mailError).pipe(
            Effect.andThen(verifications.delete(linkIdentifier)),
            Effect.andThen(verifications.delete(sentIdentifier)),
            Effect.as(false),
          ),
        ),
      );
    });

    /** The link's account and address, while it works, in a team the person is in. */
    const pendingLink = Effect.fnUntraced(function* (token: string, userId: UserId) {
      const value = yield* verifications.find(linkIdentifierOf(token));
      const claims = decodeLinkClaims(value);
      if (Option.isNone(claims)) return yield* new AgentLinkNotFound({ message: NOT_FOUND });
      const [pending] = yield* database
        .select({
          organizationId: agentAccounts.organizationId,
          vendorId: agentAccounts.vendorId,
          organizationName: organizations.name,
        })
        .from(agentAccounts)
        .innerJoin(organizations, eq(organizations.id, agentAccounts.organizationId))
        .innerJoin(
          members,
          and(eq(members.organizationId, agentAccounts.organizationId), eq(members.userId, userId)),
        )
        .where(eq(agentAccounts.id, claims.value.agentAccountId))
        .pipe(Effect.orDie);
      if (pending === undefined) return yield* new AgentLinkNotFound({ message: NOT_FOUND });
      return { ...pending, ...claims.value };
    });

    const read = Effect.fn("AgentLink.read")(function* (token: string, userId: UserId) {
      return detailsOf(yield* pendingLink(token, userId));
    });

    const link = Effect.fn("AgentLink.link")(function* (token: string, userId: UserId) {
      const pending = yield* pendingLink(token, userId);
      // Only the first to consume it links; the same link a second time finds nothing.
      const consumed = yield* verifications.consume(linkIdentifierOf(token));
      if (consumed === null) return yield* new AgentLinkNotFound({ message: NOT_FOUND });
      yield* database
        .insert(agentLinks)
        .values({
          organizationId: pending.organizationId,
          agentAccountId: pending.agentAccountId,
          email: pending.email,
          userId,
        })
        .onConflictDoUpdate({
          target: [agentLinks.agentAccountId, agentLinks.email],
          set: { userId },
        })
        .pipe(Effect.orDie);
      return detailsOf(pending);
    });

    const unlink = Effect.fn("AgentLink.unlink")(function* (
      userId: UserId,
      agentLinkId: AgentLinkId,
    ) {
      const [unlinked] = yield* database
        .delete(agentLinks)
        .where(and(eq(agentLinks.id, agentLinkId), eq(agentLinks.userId, userId)))
        .returning({ id: agentLinks.id })
        .pipe(Effect.orDie);
      if (unlinked === undefined) {
        return yield* new AgentLinkNotFound({ message: "You have no such linked email." });
      }
    });

    /** The emails the member linked to the organization's accounts. */
    const linkedEmailsOf = Effect.fn("AgentLink.linkedEmailsOf")(function* (
      organizationId: OrganizationId,
      userId: UserId,
    ) {
      return yield* database
        .select({
          id: agentLinks.id,
          email: agentLinks.email,
          agentAccountId: agentLinks.agentAccountId,
        })
        .from(agentLinks)
        .where(and(eq(agentLinks.organizationId, organizationId), eq(agentLinks.userId, userId)))
        .orderBy(agentLinks.email)
        .pipe(Effect.orDie);
    });

    return { memberOf, offer, read, link, unlink, linkedEmailsOf };
  }),
}) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Auth.layer),
    Layer.provide(Database.layer),
    Layer.provide(Mailer.layer),
    Layer.provide(ServerConfig.layer),
  );
}
