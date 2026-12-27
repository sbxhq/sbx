import { createFileRoute } from "@tanstack/react-router";
import { source } from "@/lib/source";
import { siteUrl } from "@/lib/shared";

// Built from the page list, so a new page is in the sitemap without anyone adding it.
export const Route = createFileRoute("/docs/sitemap.xml")({
  server: {
    handlers: {
      GET: () => {
        const urls = source
          .getPages()
          .map((page) => `  <url><loc>${siteUrl}${page.url}</loc></url>`)
          .join("\n");
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
          { headers: { "Content-Type": "application/xml; charset=utf-8" } },
        );
      },
    },
  },
});
