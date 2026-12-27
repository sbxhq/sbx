import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import * as Server from "../../../apps/server/src/worker.ts";
import { AgentController } from "./AgentController.ts";
import { bindingsOf, type Env, isError, type Params, webSocketPairs } from "./runtime.ts";

export { AgentController } from "./AgentController.ts";
export { RunnerApi } from "./RunnerApi.ts";

type WorkerEnv = Env & {
  /** One per agent account, named after its id. */
  readonly AGENT_CONTROLLERS: DurableObjectNamespace<AgentController>;
};

/** The app's own host serves the web app's files, except the server's `/api` and `/health`. */
const assetsFor = (request: Request, env: Env) => {
  if (env.ASSETS === undefined || env.BETTER_AUTH_URL === undefined) return undefined;
  const url = new URL(request.url);
  if (url.host !== new URL(env.BETTER_AUTH_URL).host) return undefined;
  if (url.pathname === "/health" || url.pathname === "/api" || url.pathname.startsWith("/api/"))
    return undefined;
  return env.ASSETS;
};

const isTimeout = (cause: unknown) =>
  isError(cause) &&
  (cause.name === "WorkflowTimeoutError" || cause.message.startsWith("WorkflowTimeoutError"));

const workflowRunOf = (
  event: WorkflowEvent<Params>,
  workflowStep: WorkflowStep,
): Server.WorkflowRun => ({
  instanceId: event.instanceId,
  run: (name, config, execute) => workflowStep.do(name, config, execute),
  waitForEvent: async (name, eventType, timeoutMinutes) => {
    try {
      const received = await workflowStep.waitForEvent<string>(name, {
        type: eventType,
        timeout: `${timeoutMinutes} minutes`,
      });
      return received.payload;
    } catch (cause) {
      if (isTimeout(cause)) return null;
      throw cause;
    }
  },
});

export class Operations extends WorkflowEntrypoint<WorkerEnv, Params> {
  override async run(event: WorkflowEvent<Params>, workflowStep: WorkflowStep) {
    const agentControllers = this.env.AGENT_CONTROLLERS;
    await Server.runOperation(
      event.payload,
      workflowRunOf(event, workflowStep),
      bindingsOf(this.env),
      {
        sync: (agentAccountId) => agentControllers.getByName(agentAccountId).sync(agentAccountId),
      },
    );
  }
}

export class Maintenance extends WorkflowEntrypoint<Env, Params> {
  override async run(event: WorkflowEvent<Params>, workflowStep: WorkflowStep) {
    await Server.runScheduled(
      event.payload,
      workflowRunOf(event, workflowStep),
      bindingsOf(this.env),
    );
  }
}

const handler: ExportedHandler<Env> = {
  fetch: (request, env, context) => {
    const assets = assetsFor(request, env);
    if (assets !== undefined) return assets.fetch(request);
    return Server.fetch(request, bindingsOf(env), webSocketPairs, (promise) =>
      context.waitUntil(promise),
    );
  },
  scheduled: async (controller, env) => {
    await Server.scheduled(controller.scheduledTime, bindingsOf(env));
  },
};

export default handler;
