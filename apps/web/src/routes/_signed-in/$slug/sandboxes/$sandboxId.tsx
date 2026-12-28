import { SandboxId } from "@sbx/contract";
import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { agentVendorsQuery } from "../../../../agents/use-agent-vendors.ts";
import { connectionsQuery } from "../../../../connections/use-connections.ts";
import { deadLettersQuery } from "../../../../dead-letters/use-dead-letters.ts";
import { prefetchMembers } from "../../../../people/use-members.ts";
import { SandboxPage } from "../../../../sandboxes/sandbox-page.tsx";
import { sandboxHistoryQuery, sandboxQuery } from "../../../../sandboxes/use-sandbox.ts";
import { sandboxResourcesQuery } from "../../../../sandboxes/use-sandbox-resources.ts";

export const Route = createFileRoute("/_signed-in/$slug/sandboxes/$sandboxId")({
  params: {
    parse: (params) => ({ sandboxId: Schema.decodeSync(SandboxId)(params.sandboxId) }),
  },
  loader: ({ context: { queryClient }, params: { sandboxId } }) => {
    void queryClient.query(sandboxQuery(sandboxId)).catch(noop);
    void queryClient.query(sandboxHistoryQuery(sandboxId)).catch(noop);
    void queryClient.query(sandboxResourcesQuery(sandboxId)).catch(noop);
    void queryClient.query(connectionsQuery).catch(noop);
    void queryClient.query(deadLettersQuery).catch(noop);
    void queryClient.query(agentVendorsQuery).catch(noop);
    void prefetchMembers(queryClient);
  },
  component: SandboxRoute,
});

function SandboxRoute() {
  const { sandboxId } = Route.useParams();
  return <SandboxPage key={sandboxId} sandboxId={sandboxId} />;
}
