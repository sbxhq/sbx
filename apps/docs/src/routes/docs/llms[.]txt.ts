import { createFileRoute } from "@tanstack/react-router";
import { docsLlms } from "@/lib/source";

export const Route = createFileRoute("/docs/llms.txt")({
  server: {
    handlers: {
      GET: async () => (await docsLlms.serve("/llms.txt")) ?? new Response(null, { status: 404 }),
    },
  },
});
