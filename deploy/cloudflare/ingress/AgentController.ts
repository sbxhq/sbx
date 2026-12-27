import { DurableObject } from "cloudflare:workers";

import * as Server from "../../../apps/server/src/worker.ts";
import type { RunnerApi } from "./RunnerApi.ts";
import { bindingsOf, type Env } from "./runtime.ts";

declare global {
  namespace Cloudflare {
    // oxlint-disable-next-line typescript/consistent-type-definitions -- Cloudflare's types read the main module's exports by merging into their `GlobalProps` interface.
    interface GlobalProps {
      mainModule: { RunnerApi: typeof RunnerApi };
    }
  }
}

/** The container's id in `alchemy.run.ts`, under which the class finds its image. */
const IMAGE = "controllers";
const CHECK_EVERY = 60_000;
// The alarm wakes the object every minute; a container outlives a missed check or two.
const INACTIVITY_TIMEOUT = 3 * CHECK_EVERY;
const SIGTERM = 15;
// The supervisor lets running jobs finish for up to 285 seconds after SIGTERM.
const STOP_LIMIT = 6 * CHECK_EVERY;
const CHECK_WHILE_STOPPING = 10_000;
const SBX_HOST = "sbx.internal";

const fingerprintOf = async (parts: ReadonlyArray<string>) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(parts)),
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

/** The dispatch key lives only in the container's environment, never in storage. */
export class AgentController extends DurableObject<Env> {
  async sync(agentAccountId: string) {
    await this.ctx.storage.put("agentAccountId", agentAccountId);
    await this.ctx.blockConcurrencyWhile(() => this.converge(agentAccountId));
  }

  override async alarm() {
    const agentAccountId = await this.ctx.storage.get<string>("agentAccountId");
    if (agentAccountId === undefined) return;
    await this.ctx.blockConcurrencyWhile(() => this.converge(agentAccountId));
  }

  private async converge(agentAccountId: string) {
    const controllerToRun = await Server.agentControllerToRun(agentAccountId, bindingsOf(this.env));
    const container = this.ctx.container;
    if (controllerToRun === null) {
      if (container?.running) await container.destroy();
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      console.log("The account's controller no longer runs", { agentAccountId });
      return;
    }
    // Miniflare runs no containers: locally the Compose controllers service runs every account.
    if (container === undefined) {
      console.log("No container runtime here; the controller isn't started", { agentAccountId });
      return;
    }
    // Set before anything that can fail, so a failed start is tried again within a minute.
    await this.ctx.storage.setAlarm(Date.now() + CHECK_EVERY);
    const image = container.images[IMAGE];
    if (image === undefined) throw new Error(`The AgentController class has no ${IMAGE} image`);
    const fingerprint = await fingerprintOf([
      image,
      controllerToRun.vendorId,
      controllerToRun.dispatchKey,
    ]);
    const startedWith = await this.ctx.storage.get<string>("fingerprint");
    if (container.running && startedWith !== fingerprint) {
      const stopAskedAt = await this.ctx.storage.get<number>("stopAskedAt");
      if (stopAskedAt === undefined) {
        container.signal(SIGTERM);
        await this.ctx.storage.put("stopAskedAt", Date.now());
        console.log("Asked the controller to stop once its jobs finish, to start it anew", {
          agentAccountId,
        });
      } else if (Date.now() - stopAskedAt >= STOP_LIMIT) {
        await container.destroy();
      }
      if (container.running) await this.ctx.storage.setAlarm(Date.now() + CHECK_WHILE_STOPPING);
    }
    if (!container.running) {
      container.start({
        image,
        instance: "lite",
        enableInternet: true,
        env: {
          SBX_URL: `http://${SBX_HOST}`,
          SBX_AGENT_ACCOUNT_ID: agentAccountId,
          SBX_AGENT_VENDOR_ID: controllerToRun.vendorId,
          SBX_DISPATCH_KEY: controllerToRun.dispatchKey,
        },
      });
      await this.ctx.storage.put("fingerprint", fingerprint);
      await this.ctx.storage.delete("stopAskedAt");
    }
    // A stopping controller still finishes its jobs through sbx.
    await container.interceptOutboundHttp(SBX_HOST, this.ctx.exports.RunnerApi);
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT);
  }
}
