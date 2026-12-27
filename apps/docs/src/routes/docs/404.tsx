import { createFileRoute } from "@tanstack/react-router";
import { DefaultNotFound } from "fumadocs-ui/layouts/home/not-found";

// Prerendered and copied to docs/404.html (package.json), which Cloudflare answers missing /docs pages with.
export const Route = createFileRoute("/docs/404")({
  component: DefaultNotFound,
  head: () => ({
    meta: [{ title: "Not found · sbx docs" }, { name: "robots", content: "noindex" }],
  }),
});
