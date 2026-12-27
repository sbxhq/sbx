import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { docsClient, source } from "@/lib/source";
import {
  DocsBody,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from "fumadocs-ui/layouts/docs/page";
import { getPageImageUrl, siteUrl } from "@/lib/shared";
import { staticFunctionMiddleware } from "@tanstack/start-static-server-functions";
import { Suspense, use } from "react";
import { useMDXComponents } from "@/components/mdx";
import { DefaultNotFound } from "fumadocs-ui/layouts/home/not-found";

export const Route = createFileRoute("/docs/$")({
  component: Page,
  notFoundComponent: DefaultNotFound,
  loader: async ({ params }) => {
    const slugs = params._splat?.split("/") ?? [];
    // In the browser a missing page's prerendered data is a 404, which fails the fetch.
    const docsPage = await loader({ data: slugs }).catch(() => {
      throw notFound();
    });
    await docsClient.getPage(docsPage.path)?.preload();
    return docsPage;
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {};
    const title = `${loaderData.title} · sbx docs`;
    const url = `${siteUrl}${loaderData.url}`;
    const image = `${siteUrl}${loaderData.imageUrl}`;
    const description = loaderData.description ?? "";
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:type", content: "article" },
        { property: "og:site_name", content: "sbx" },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:url", content: url },
        { property: "og:image", content: image },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: title },
        { name: "twitter:description", content: description },
        { name: "twitter:image", content: image },
      ],
      links: [
        { rel: "canonical", href: url },
        { rel: "alternate", type: "text/markdown", href: `${siteUrl}${loaderData.markdownUrl}` },
      ],
      scripts: [
        {
          type: "application/ld+json",
          // `<` escaped, so no text in a page's title or description can close the script element.
          // The @ids are the landing page's, so both describe one organization.
          children: JSON.stringify({
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "Organization",
                "@id": `${siteUrl}/#organization`,
                name: "sbx",
                url: `${siteUrl}/`,
                logo: `${siteUrl}/icon-512.png`,
                sameAs: ["https://github.com/sbxhq/sbx"],
              },
              {
                "@type": "WebSite",
                "@id": `${siteUrl}/docs#website`,
                name: "sbx docs",
                url: `${siteUrl}/docs`,
                publisher: { "@id": `${siteUrl}/#organization` },
              },
              {
                "@type": "TechArticle",
                "@id": url,
                headline: loaderData.title,
                description,
                url,
                image,
                inLanguage: "en",
                datePublished: loaderData.published,
                dateModified: loaderData.modified,
                isPartOf: { "@id": `${siteUrl}/docs#website` },
                author: { "@id": `${siteUrl}/#organization` },
                publisher: { "@id": `${siteUrl}/#organization` },
              },
            ],
          }).replaceAll("<", "\\u003c"),
        },
      ],
    };
  },
});

const loader = createServerFn({
  method: "GET",
})
  .validator((slugs: string[]) => slugs)
  .middleware([staticFunctionMiddleware])
  .handler(async ({ data: slugs }) => {
    const page = source.getPage(slugs);
    if (!page) throw notFound();
    const commitDates = await commitDatesOf(`content/docs/${page.path}`);

    return {
      path: page.path,
      title: page.data.title,
      description: page.data.description,
      url: page.url,
      markdownUrl: `${page.url}.md`,
      imageUrl: getPageImageUrl(page).url,
      published: commitDates.at(-1),
      modified: commitDates.at(0),
    };
  });

/**
 * A docs file's commit dates, newest first. Prerendering runs this at build time; a shallow checkout
 * has only its last commit, so it gives none rather than dates that are wrong.
 */
async function commitDatesOf(file: string) {
  const { execFileSync } = await import("node:child_process");
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  if (git("rev-parse", "--is-shallow-repository") === "true") return [];
  return git("log", "--follow", "--format=%cI", "--", file).split("\n").filter(Boolean);
}

function Content({
  path,
  title,
  markdownUrl,
  modified,
}: {
  path: string;
  title: string;
  markdownUrl: string;
  modified?: string;
}) {
  const page = docsClient.getPage(path);
  if (!page) throw new Error(`unknown page: ${path}`);

  const { toc } = use(page.load());
  const MDX = page.body;

  return (
    // The previous and next links show only their titles, not each page's description beneath.
    <DocsPage toc={toc} footer={{ className: "[&>a>p]:hidden" }}>
      {/* No description under the title: it is the page's meta description, not a gray subtitle. */}
      <DocsTitle>{title}</DocsTitle>
      <div className="flex flex-row gap-2 items-center border-b pb-6">
        <MarkdownCopyButton markdownUrl={markdownUrl} />
        <ViewOptionsPopover markdownUrl={markdownUrl} />
      </div>
      <DocsBody>
        <MDX components={useMDXComponents()} />
      </DocsBody>
      {modified && <LastUpdated date={modified} />}
    </DocsPage>
  );
}

// Written out in the HTML, as the structured data's dateModified, so readers and crawlers see one
// date. UTC and a fixed locale, so the prerendered text and the browser's render agree.
const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });

function LastUpdated({ date }: { date: string }) {
  return (
    <p className="text-sm text-muted-foreground">
      Last updated: <time dateTime={date}>{dateFormat.format(new Date(date))}</time>
    </p>
  );
}

function Page() {
  const docsPage = Route.useLoaderData();

  return (
    <Suspense>
      <Content {...docsPage} />
    </Suspense>
  );
}
