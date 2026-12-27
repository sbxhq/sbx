import { createFileRoute, Outlet } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { staticFunctionMiddleware } from "@tanstack/start-static-server-functions";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { useFumadocsLoader } from "fumadocs-core/source/client";
import { source } from "@/lib/source";
import { baseOptions } from "@/lib/layout.shared";

export const Route = createFileRoute("/docs")({
  component: Layout,
  loader: () => loader(),
  // the page tree is the same for every page, load it once
  staleTime: Infinity,
});

const loader = createServerFn({
  method: "GET",
})
  .middleware([staticFunctionMiddleware])
  .handler(async () => ({
    pageTree: await source.serializePageTree(source.getPageTree()),
  }));

function Layout() {
  const { pageTree } = useFumadocsLoader(Route.useLoaderData());

  return (
    <DocsLayout {...baseOptions()} tree={pageTree} sidebar={{ footer: <LegalLinks /> }}>
      <Outlet />
    </DocsLayout>
  );
}

// The landing page's footer links, so every docs page reaches the terms, the privacy policy and
// the imprint too.
const legalLinks = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/imprint", label: "Imprint" },
];

function LegalLinks() {
  return (
    <nav className="flex gap-3 pt-3 text-xs text-muted-foreground">
      {legalLinks.map((link) => (
        <a key={link.href} href={link.href} className="hover:text-foreground">
          {link.label}
        </a>
      ))}
    </nav>
  );
}
