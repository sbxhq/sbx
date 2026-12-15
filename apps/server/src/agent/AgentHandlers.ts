import { Api, CurrentUser } from "@sbx/contract";
import * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import * as Layer from "effect/Layer";

import { AgentAccount } from "./AgentAccount.ts";

export const AgentHandlers = HttpApiBuilder.group(
  Api,
  "agent",
  Effect.fn(function* (handlers) {
    const agentAccount = yield* AgentAccount;
    return handlers.handleAll({
      agentVendors: () => Effect.succeed(agentAccount.vendors),
      agentAccounts: Effect.fn(function* () {
        const { organizationId, userId } = yield* CurrentUser;
        return yield* agentAccount.list(organizationId, userId);
      }),
      addAgentAccount: Effect.fn(function* ({ payload }) {
        const { organizationId, userId } = yield* CurrentUser;
        return yield* agentAccount.add(organizationId, userId, payload);
      }),
      removeAgentAccount: Effect.fn(function* ({ params }) {
        const { organizationId, userId } = yield* CurrentUser;
        return yield* agentAccount.remove(organizationId, userId, params.agentAccountId);
      }),
    });
  }),
).pipe(Layer.provide(AgentAccount.layer));
