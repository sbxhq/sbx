import * as Redacted from "effect/Redacted";

import type { PortEndpoint } from "../connection/provider/ProviderClient.ts";

/** The WebSocket to websocat in the VM: the provider's endpoint for its port, with what lets sbx in. */
export const websocatRequestOf = (portEndpoint: PortEndpoint) => {
  const url = new URL(Redacted.value(portEndpoint.origin));
  url.protocol = url.protocol.replace("http", "ws");
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(portEndpoint.headers)) {
    headers[name] = Redacted.value(value);
  }
  const cookie = Object.entries(portEndpoint.cookies)
    .map(([name, value]) => `${name}=${Redacted.value(value)}`)
    .join("; ");
  if (cookie !== "") headers.cookie = cookie;
  return { url: url.href, headers };
};
