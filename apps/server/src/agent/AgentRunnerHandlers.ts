import { Api } from "@sbx/contract";
import * as Effect from "effect/Effect";
import { HttpApiBuilder } from "effect/http-api";
import * as Layer from "effect/Layer";

import { AgentAccount } from "./AgentAccount.ts";
import { AgentDispatch } from "./AgentDispatch.ts";

export const AgentRunnerHandlers = HttpApiBuilder.group(
  Api,
  "agentRunner",
  Effect.fn(function* (handlers) {
    const agentAccount = yield* AgentAccount;
    const agentDispatch = yield* AgentDispatch;
    return handlers.handleAll({
      agentAccountsToRun: () => agentAccount.accountsToRun,
      accountSessionTypes: ({ params }) => agentAccount.sessionTypesOf(params.agentAccountId),
      controllerCredentials: ({ params }) => agentAccount.credentials(params.agentAccountId),
      reportControllers: ({ payload }) => agentAccount.recordReports(payload.reports),
      reportAccountControllers: ({ params, payload }) =>
        agentAccount.recordAccountReports(params.agentAccountId, payload.reports),
      runAgentJob: ({ params, payload }) => agentDispatch.runJob(params.agentAccountId, payload),
    });
  }),
).pipe(Layer.provide([AgentAccount.layer, AgentDispatch.layer]));
