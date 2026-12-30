import { assetOf } from "./assetOf.ts";
import { isServerPath } from "./isServerPath.ts";

type Env = {
  readonly ASSETS: Fetcher;
  /** The Worker `ingress/worker.ts`, which runs sbx's server. */
  readonly SERVER: Fetcher;
};

/**
 * The app's host. It holds none of the server's code, so a page never waits for a server that
 * isn't running yet to load, which takes about half a second.
 */
const handler: ExportedHandler<Env> = {
  fetch: (request, env) => {
    if (isServerPath(new URL(request.url).pathname)) return env.SERVER.fetch(request);
    return assetOf(request, env.ASSETS);
  },
};

export default handler;
