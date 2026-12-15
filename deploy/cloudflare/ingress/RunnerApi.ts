import { WorkerEntrypoint } from "cloudflare:workers";

import * as Server from "../../../apps/server/src/worker.ts";
import { bindingsOf, type Env, webSocketPairs } from "./runtime.ts";

const RUNNER_API = "/api/agent-runners/";

/** A controller container's only route to sbx, through its Durable Object's interception. */
export class RunnerApi extends WorkerEntrypoint<Env> {
  override fetch(request: Request) {
    if (!new URL(request.url).pathname.startsWith(RUNNER_API)) {
      return new Response("Not found", { status: 404 });
    }
    return Server.fetch(request, bindingsOf(this.env), webSocketPairs, (promise) =>
      this.ctx.waitUntil(promise),
    );
  }
}
