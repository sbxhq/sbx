import { SiteFooter } from "./site-footer.tsx";
import { SiteHeader } from "./site-header.tsx";

/** `html` is our own Markdown, rendered at build time (vite.config.ts), never visitors' input. */
export function LegalPage({ html }: { html: string }) {
  return (
    <div className="flex min-h-svh flex-col">
      <SiteHeader />
      <main className="flex-1">
        <article
          data-legal-prose
          className="mx-auto max-w-3xl px-6 pt-32 pb-16"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </main>
      <SiteFooter />
    </div>
  );
}
