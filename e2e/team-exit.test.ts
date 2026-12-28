import { newId } from "../packages/contract/src/ids.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Redacted from "effect/Redacted";
import { SqlClient } from "effect/sql/SqlClient";
import * as Crypto from "node:crypto";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { Database } from "../apps/server/src/database/Database.ts";
import { withInvocationDatabase } from "../apps/server/src/database/InvocationDatabase.ts";

// Handing over, leaving, removing and deleting a team, through the running server's API, with the
// database read after each answer. Run against `bun run dev` and the database it uses:
// SBX_TEAM_TEST_URL=http://127.0.0.1:5173 SBX_TEAM_TEST_DATABASE_URL=… bunx vp test run e2e/team-exit.test.ts
// People, teams and sessions are written straight to the database (a session is sent as a bearer
// token), so no sign-up, email or rate limit is involved; everything a test writes is its own.
const baseUrl = process.env["SBX_TEAM_TEST_URL"] ?? "";
const databaseUrl = process.env["SBX_TEAM_TEST_DATABASE_URL"] ?? "";

const runtime = ManagedRuntime.make(Layer.mergeAll(Database.layer));
const createdUsers: Array<string> = [];
const createdOrganizations: Array<string> = [];

type Row = Record<string, string | number | boolean | null>;

const sql = <A extends Row>(
  templateStringsArray: TemplateStringsArray,
  ...values: ReadonlyArray<string | number | boolean>
) =>
  runtime.runPromise(
    SqlClient.use((client) => client<A>(templateStringsArray, ...values)).pipe(
      Effect.orDie,
      withInvocationDatabase(Redacted.make(databaseUrl)),
    ),
  );

type Person = { userId: string; personalId: string; token: string };

const person = async (name: string): Promise<Person> => {
  const userId = newId("user");
  const personalId = newId("organization");
  const token = Crypto.randomBytes(16).toString("hex");
  createdUsers.push(userId);
  createdOrganizations.push(personalId);
  await sql`insert into users (id, name, email, email_verified, created_at, updated_at)
    values (${userId}, ${name}, ${`team-test+${userId}@example.com`}, true, now(), now())`;
  await sql`insert into organizations (id, name, slug, created_at, personal)
    values (${personalId}, ${name}, ${personalId.replace("_", "-")}, now(), true)`;
  await sql`insert into members (id, organization_id, user_id, role, created_at)
    values (${newId("member")}, ${personalId}, ${userId}, 'owner', now())`;
  await sql`insert into sessions (id, token, user_id, expires_at, created_at, updated_at, active_organization_id)
    values (${newId("session")}, ${token}, ${userId}, now() + interval '1 hour', now(), now(), ${personalId})`;
  return { userId, personalId, token };
};

/** A team with these members, each session open in it, as a person's would be on its pages. */
const team = async (members: ReadonlyArray<[Person, "owner" | "admin" | "member"]>) => {
  const organizationId = newId("organization");
  createdOrganizations.push(organizationId);
  await sql`insert into organizations (id, name, slug, created_at, personal)
    values (${organizationId}, 'Northwind', ${organizationId.replace("_", "-")}, now(), false)`;
  await Promise.all(
    members.map(async ([member, role]) => {
      await sql`insert into members (id, organization_id, user_id, role, created_at)
        values (${newId("member")}, ${organizationId}, ${member.userId}, ${role}, now())`;
      await sql`update sessions set active_organization_id = ${organizationId} where user_id = ${member.userId}`;
    }),
  );
  return organizationId;
};

/** An agent account the person added in the organization; its key is never read here. */
const agentAccount = async (holdingPerson: Person, organizationId: string) => {
  const agentAccountId = newId("agent_account");
  await sql`insert into agent_accounts (id, organization_id, user_id, vendor_id)
    values (${agentAccountId}, ${organizationId}, ${holdingPerson.userId}, 'amp')`;
  return agentAccountId;
};

const call = async (actingPerson: Person, method: string, path: string, body?: object) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${actingPerson.token}`,
      origin: baseUrl,
      "content-type": "application/json",
    },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  return { status: response.status, message: messageOf(text) };
};

const messageOf = (text: string) => {
  if (!text.startsWith("{")) return text;
  const parsed: { message?: string } = JSON.parse(text);
  return parsed.message ?? text;
};

const rolesIn = async (organizationId: string) =>
  Object.fromEntries(
    (
      await sql<{ user_id: string; role: string }>`
        select user_id, role from members where organization_id = ${organizationId}`
    ).map((member) => [member.user_id, member.role]),
  );

const activeOrganizationOf = async (sessionPerson: Person) =>
  (
    await sql<{ active_organization_id: string }>`
      select active_organization_id from sessions where user_id = ${sessionPerson.userId}`
  )[0]?.active_organization_id;

const accountExists = async (agentAccountId: string) =>
  (await sql`select 1 from agent_accounts where id = ${agentAccountId}`).length === 1;

/** The controller teardowns queued for the account, which stop its container. */
const teardownsOf = async (agentAccountId: string) =>
  (
    await sql`select 1 from outbox where kind = 'AgentControllerSync'
      and deduplication_key = 'removed' and payload::text like ${`%${agentAccountId}%`}`
  ).length;

afterAll(async () => {
  if (databaseUrl !== "" && createdUsers.length > 0) {
    await runtime.runPromise(
      Effect.gen(function* () {
        const client = yield* SqlClient;
        const users = client.in(createdUsers);
        const organizations = client.in(createdOrganizations);
        yield* client`delete from sessions where user_id in ${users}`;
        yield* client`delete from agent_accounts where user_id in ${users}`;
        yield* client`delete from members where user_id in ${users}`;
        yield* client`delete from subscriptions where organization_id in ${organizations}`;
        yield* client`delete from invitations where organization_id in ${organizations}`;
        yield* client`delete from organizations where id in ${organizations}`;
        yield* client`delete from users where id in ${users}`;
      }).pipe(Effect.orDie, withInvocationDatabase(Redacted.make(databaseUrl))),
    );
  }
  await runtime.dispose();
});

describe.runIf(baseUrl !== "" && databaseUrl !== "")(
  "leaving, removing and deleting a team",
  () => {
    it("lets a member leave: their membership, session and agent accounts go, others' stay", async () => {
      const ann = await person("Ann");
      const bob = await person("Bob");
      const northwind = await team([
        [ann, "owner"],
        [bob, "member"],
      ]);
      const bobsAccount = await agentAccount(bob, northwind);
      const annsAccount = await agentAccount(ann, northwind);

      expect(await call(bob, "POST", `/api/organizations/${northwind}/leave`)).toEqual({
        status: 204,
        message: "",
      });
      expect(await rolesIn(northwind)).toEqual({ [ann.userId]: "owner" });
      expect(await activeOrganizationOf(bob)).toBe(bob.personalId);
      expect(await accountExists(bobsAccount)).toBe(false);
      expect(await teardownsOf(bobsAccount)).toBe(1);
      expect(await accountExists(annsAccount)).toBe(true);
      expect(await teardownsOf(annsAccount)).toBe(0);
      expect((await call(bob, "POST", `/api/organizations/${northwind}/leave`)).status).toBe(404);
    });

    it("keeps an owner: the only owner can't leave, and of two owners leaving at once one stays", async () => {
      const ann = await person("Ann");
      const bob = await person("Bob");
      const carol = await person("Carol");
      const northwind = await team([
        [ann, "owner"],
        [bob, "member"],
      ]);
      expect(await call(ann, "POST", `/api/organizations/${northwind}/leave`)).toEqual({
        status: 409,
        message: "You're its only owner. Transfer ownership first.",
      });

      const acme = await team([
        [ann, "owner"],
        [carol, "owner"],
        [bob, "member"],
      ]);
      const answers = await Promise.all([
        call(ann, "POST", `/api/organizations/${acme}/leave`),
        call(carol, "POST", `/api/organizations/${acme}/leave`),
      ]);
      expect(
        answers.map((answer) => answer.status).toSorted((left, right) => left - right),
      ).toEqual([204, 409]);
      expect(
        Object.values(await rolesIn(acme)).toSorted((left, right) => left.localeCompare(right)),
      ).toEqual(["member", "owner"]);
    });

    it("refuses the last member's leaving and a deletion that isn't the last owner's", async () => {
      const ann = await person("Ann");
      const bob = await person("Bob");
      const alone = await team([[ann, "owner"]]);
      expect(await call(ann, "POST", `/api/organizations/${alone}/leave`)).toEqual({
        status: 409,
        message: "You're its last member. Delete the team instead.",
      });
      const northwind = await team([
        [ann, "owner"],
        [bob, "member"],
      ]);
      expect(await call(bob, "DELETE", `/api/organizations/${northwind}`)).toEqual({
        status: 409,
        message: "Only owners can delete the team.",
      });
      expect(await call(ann, "DELETE", `/api/organizations/${northwind}`)).toEqual({
        status: 409,
        message: "Others are still in it. Remove them under People first.",
      });
    });

    it("hands a team over: the member becomes its owner and the owner an admin", async () => {
      const ann = await person("Ann");
      const bob = await person("Bob");
      const stranger = await person("Stranger");
      const northwind = await team([
        [ann, "owner"],
        [bob, "member"],
      ]);
      const owner = `/api/organizations/${northwind}/owner`;
      expect((await call(bob, "PUT", owner, { userId: bob.userId })).status).toBe(403);
      expect(await call(ann, "PUT", owner, { userId: ann.userId })).toEqual({
        status: 409,
        message: "You're its owner already.",
      });
      expect(await call(ann, "PUT", owner, { userId: stranger.userId })).toEqual({
        status: 409,
        message: "They aren't in this team any more.",
      });
      expect((await call(ann, "PUT", owner, { userId: bob.userId })).status).toBe(204);
      expect(await rolesIn(northwind)).toEqual({ [ann.userId]: "admin", [bob.userId]: "owner" });
      expect((await call(ann, "PUT", owner, { userId: ann.userId })).status).toBe(403);
      expect((await call(ann, "POST", `/api/organizations/${northwind}/leave`)).status).toBe(204);
    });

    it("removes a member as they would leave, and lets only an owner remove an owner", async () => {
      const ann = await person("Ann");
      const dana = await person("Dana");
      const bob = await person("Bob");
      const northwind = await team([
        [ann, "owner"],
        [dana, "admin"],
        [bob, "member"],
      ]);
      const bobsAccount = await agentAccount(bob, northwind);
      const member = (removedPerson: Person) =>
        `/api/organizations/${northwind}/members/${removedPerson.userId}`;

      expect((await call(bob, "DELETE", member(dana))).status).toBe(403);
      expect(await call(dana, "DELETE", member(ann))).toEqual({
        status: 409,
        message: "Only owners can remove an owner.",
      });
      expect(await call(dana, "DELETE", member(dana))).toEqual({
        status: 409,
        message: "You can't remove yourself. Leave the team under General.",
      });
      expect((await call(dana, "DELETE", member(bob))).status).toBe(204);
      expect(await rolesIn(northwind)).toEqual({ [ann.userId]: "owner", [dana.userId]: "admin" });
      expect(await activeOrganizationOf(bob)).toBe(bob.personalId);
      expect(await accountExists(bobsAccount)).toBe(false);
      expect(await teardownsOf(bobsAccount)).toBe(1);
      expect(await call(dana, "DELETE", member(bob))).toEqual({
        status: 409,
        message: "They aren't in this team any more.",
      });
    });

    it("deletes a team once its last owner is alone and its plan won't renew", async () => {
      const ann = await person("Ann");
      const northwind = await team([[ann, "owner"]]);
      const subscriptionId = newId("subscription");
      await sql`insert into subscriptions (id, organization_id, plan, period, status, seats,
        current_period_end, cancel_at_period_end, created_at, updated_at)
      values (${subscriptionId}, ${northwind}, 'team', 'month', 'active', 1,
        now() + interval '20 days', false, now(), now())`;
      await sql`insert into invitations (id, organization_id, email, role, status, expires_at, created_at, inviter_id)
      values (${newId("invitation")}, ${northwind}, 'carol@example.com', 'member', 'pending',
        now() + interval '1 day', now(), ${ann.userId})`;
      expect(await call(ann, "DELETE", `/api/organizations/${northwind}`)).toEqual({
        status: 409,
        message: "Its plan still renews. Cancel it under Plan and billing first.",
      });

      await sql`update subscriptions set cancel_at_period_end = true where id = ${subscriptionId}`;
      expect((await call(ann, "DELETE", `/api/organizations/${northwind}`)).status).toBe(204);
      expect(await rolesIn(northwind)).toEqual({});
      expect(await activeOrganizationOf(ann)).toBe(ann.personalId);
      expect(await sql`select 1 from invitations where organization_id = ${northwind}`).toEqual([]);
      expect(
        (
          await sql`select 1 from outbox where kind = 'OrganizationDeletion'
          and payload::text like ${`%${northwind}%`}`
        ).length,
      ).toBe(1);
    });

    it("holds off someone joining while the team is deleted, and refuses the deletion then", async () => {
      const ann = await person("Ann");
      const carol = await person("Carol");
      const northwind = await team([[ann, "owner"]]);
      // Carol's joining, as accepting an invitation writes it, still open when the deletion starts.
      const joined = await runtime.runPromise(Deferred.make<void>());
      const commit = await runtime.runPromise(Deferred.make<void>());
      const joining = runtime.runFork(
        SqlClient.use((client) =>
          client.withTransaction(
            Effect.gen(function* () {
              yield* client`insert into members (id, organization_id, user_id, role, created_at)
              values (${newId("member")}, ${northwind}, ${carol.userId}, 'member', now())`;
              yield* Deferred.succeed(joined, undefined);
              yield* Deferred.await(commit);
            }),
          ),
        ).pipe(Effect.orDie, withInvocationDatabase(Redacted.make(databaseUrl))),
      );
      await runtime.runPromise(Deferred.await(joined));
      let answered = false;
      const deletion = call(ann, "DELETE", `/api/organizations/${northwind}`).then((answer) => {
        answered = true;
        return answer;
      });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      // Still waiting on the organization's row, which Carol's foreign key holds.
      expect(answered).toBe(false);
      await runtime.runPromise(Deferred.succeed(commit, undefined));
      await runtime.runPromise(Fiber.join(joining));
      expect(await deletion).toEqual({
        status: 409,
        message: "Others are still in it. Remove them under People first.",
      });
      expect(Object.keys(await rolesIn(northwind))).toHaveLength(2);
    });

    it("turns off Better Auth's own leave, delete and remove-member", async () => {
      const ann = await person("Ann");
      const bob = await person("Bob");
      const northwind = await team([
        [ann, "owner"],
        [bob, "member"],
      ]);
      const answers = await Promise.all([
        call(ann, "POST", "/api/auth/organization/leave", { organizationId: northwind }),
        call(ann, "POST", "/api/auth/organization/delete", { organizationId: northwind }),
        call(ann, "POST", "/api/auth/organization/remove-member", {
          organizationId: northwind,
          memberIdOrEmail: bob.userId,
        }),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual([404, 404, 404]);
      expect(Object.keys(await rolesIn(northwind))).toHaveLength(2);
    });
  },
);
