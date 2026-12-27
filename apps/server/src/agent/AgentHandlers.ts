import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import * as Layer from "effect/Layer";

import { AgentAccount } from "./AgentAccount.ts";
import { AgentLink } from "./AgentLink.ts";

export const AgentHandlers = HttpApiBuilder.group(
  Api,
  "agent",
  Effect.fn(function* (handlers) {
    const agentAccount = yield* AgentAccount;
    const agentLink = yield* AgentLink;
    return handlers.handleAll({
      agentVendors: Effect.fn(function* () {
        const { organizationId } = yield* CurrentUser;
        return yield* agentAccount.vendors(organizationId);
      }),
      agentAccounts: Effect.fn(function* () {
        const { organizationId, userId } = yield* CurrentUser;
        return yield* agentAccount.list(organizationId, userId);
      }),
      addAgentAccount: Effect.fn(function* ({ payload }) {
        const { organizationId, userId, role } = yield* CurrentUser;
        return yield* agentAccount.add(organizationId, { userId, role }, payload);
      }),
      removeAgentAccount: Effect.fn(function* ({ params }) {
        const { organizationId, userId, role } = yield* CurrentUser;
        return yield* agentAccount.remove(organizationId, { userId, role }, params.agentAccountId);
      }),
      agentLink: Effect.fn(function* ({ payload }) {
        const { userId } = yield* CurrentUser;
        return yield* agentLink.read(payload.token, userId);
      }),
      linkAgentEmail: Effect.fn(function* ({ payload }) {
        const { userId } = yield* CurrentUser;
        return yield* agentLink.link(payload.token, userId);
      }),
      unlinkAgentEmail: Effect.fn(function* ({ params }) {
        const { userId } = yield* CurrentUser;
        return yield* agentLink.unlink(userId, params.agentLinkId);
      }),
    });
  }),
).pipe(Layer.provide([AgentAccount.layer, AgentLink.layer]));
