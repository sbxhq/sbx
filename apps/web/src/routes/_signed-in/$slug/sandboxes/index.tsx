import { noop } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";

import { agentVendorsQuery } from "../../../../agents/use-agent-vendors.ts";
import { prefetchMembers } from "../../../../people/use-members.ts";
import { SandboxesPage } from "../../../../sandboxes/sandboxes-page.tsx";
import { sandboxesQuery } from "../../../../sandboxes/use-sandboxes.ts";

export const Route = createFileRoute("/_signed-in/$slug/sandboxes/")({
  // The rows, and what they say about each: who started it and which agent runs in it.
  loader: ({ context: { queryClient } }) => {
    void queryClient.query(sandboxesQuery).catch(noop);
    void queryClient.query(agentVendorsQuery).catch(noop);
    void prefetchMembers(queryClient);
  },
  component: SandboxesPage,
});
