import tailwindcss from "@tailwindcss/vite";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { marked } from "marked";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { createElement, StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { createServer, defineConfig, type Plugin, type ViteDevServer } from "vite-plus";

/** The legal pages are Markdown, turned into HTML at build time so no parser ships to the browser. */
const markdownAsHtml = {
  name: "markdown-as-html",
  transform: (source: string, id: string) => {
    if (!id.endsWith(".md")) return null;
    // Without the line breaks between block tags, which only weigh on the bundle.
    const html = marked.parse(source, { async: false }).replaceAll(">\n<", "><");
    return { code: `export default ${JSON.stringify(html)};`, map: null };
  },
};

const siteUrl = "https://getsbx.com";

/** Every page, by file name; each is built, prerendered and listed in the sitemap. */
const pageNames = ["index", "terms", "privacy", "imprint"];

const pageOf = (name: string) => resolve(import.meta.dirname, `${name}.html`);

/** Cloudflare serves terms.html at /terms (`appType: "mpa"` below). */
const urlOf = (name: string) => {
  if (name === "index") return `${siteUrl}/`;
  return `${siteUrl}/${name}`;
};

const sitemap = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...pageNames.map((name) => `  <url><loc>${urlOf(name)}</loc></url>`),
  "</urlset>",
  "",
].join("\n");

const emptyRoot = '<div id="root"></div>';

/**
 * Renders each page's React tree into its HTML at build time (`src/prerender.tsx`), so the built
 * page holds its text for crawlers that run no JavaScript; `render-page.tsx` hydrates it. Writes
 * the sitemap from the same pages, and security.txt.
 */
const prerender = (): Plugin => {
  let server: ViteDevServer | undefined;
  return {
    name: "prerender",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "sitemap.xml", source: sitemap });
      // The homepage's Markdown twin, for agents that ask for /index.md: llms.txt is that summary.
      this.emitFile({
        type: "asset",
        fileName: "index.md",
        source: readFileSync(resolve(import.meta.dirname, "public/llms.txt"), "utf8"),
      });
      // RFC 9116 wants Expires under a year ahead; each build moves it, as the preview domain's does.
      const expires = new Date();
      expires.setUTCFullYear(expires.getUTCFullYear() + 1);
      expires.setUTCHours(0, 0, 0, 0);
      this.emitFile({
        type: "asset",
        fileName: ".well-known/security.txt",
        source: `Contact: mailto:batuhan.ckr@outlook.de
Expires: ${expires.toISOString()}
Preferred-Languages: en, de
Canonical: ${siteUrl}/.well-known/security.txt
`,
      });
    },
    transformIndexHtml: {
      order: "post",
      handler: async (html, { filename }) => {
        server ??= await createServer({
          configFile: resolve(import.meta.dirname, "vite.config.ts"),
          server: { middlewareMode: true, hmr: false },
          appType: "custom",
          logLevel: "error",
        });
        const { pages, structuredData } = await server.ssrLoadModule("/src/prerender.tsx");
        const name = basename(filename, ".html");
        const page = pages[name];
        if (page === undefined) throw new Error(`src/prerender.tsx has no page for ${name}.html`);
        if (!html.includes(emptyRoot)) throw new Error(`${name}.html has no ${emptyRoot}`);
        const rendered = renderToString(createElement(StrictMode, null, page));
        const withPage = html.replace(emptyRoot, `<div id="root">${rendered}</div>`);
        const pageStructuredData = structuredData[name];
        if (pageStructuredData === undefined) return withPage;
        // `<` escaped, so no text in the data can close the script element.
        const json = JSON.stringify(pageStructuredData).replaceAll("<", "\\u003c");
        return withPage.replace(
          "</head>",
          `<script type="application/ld+json">${json}</script></head>`,
        );
      },
    },
    closeBundle: async () => {
      await server?.close();
    },
  };
};

export default defineConfig({
  plugins: [
    prerender(),
    markdownAsHtml,
    react(),
    babel({
      parserOpts: { plugins: ["typescript", "jsx"] },
      presets: [reactCompilerPreset()],
    }),
    tailwindcss(),
  ],
  // Cloudflare serves terms.html at /terms, and Vite's dev server does the same.
  appType: "mpa",
  build: {
    rolldownOptions: {
      input: Object.fromEntries(pageNames.map((name) => [name, pageOf(name)])),
      // React in a chunk of its own stays cached across deploys and keeps each file under 250 KB.
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
  server: { host: "127.0.0.1", port: 5180, strictPort: true },
  preview: { host: "127.0.0.1", port: 5180, strictPort: true },
});
