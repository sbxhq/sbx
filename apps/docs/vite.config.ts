import react from "@vitejs/plugin-react";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { defineConfig, runnerImport } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { execFileSync } from "node:child_process";
import { glob } from "node:fs/promises";
import { getSlugs } from "fumadocs-core/source";
import { getPageImageUrl } from "./src/lib/shared";

// Docs pages are dated from their git history (src/routes/docs/$.tsx), and Cloudflare's build checks
// out only the last commit, so fetch the rest first. Without it the pages go undated, as before.
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
try {
  if (git("rev-parse", "--is-shallow-repository") === "true")
    git("fetch", "--unshallow", "--quiet");
} catch {
  // No git, or no way to fetch: the pages go undated.
}

// TanStack Start prerenders responses as text, which breaks images, and requests files with a trailing slash
const nitroRoutes: string[] = [];
for await (const entry of glob("**/*.{md,mdx}", { cwd: "content/docs" })) {
  nitroRoutes.push(getPageImageUrl({ slugs: getSlugs(entry) }).url);
}

const { docsLlms } = (
  await runnerImport<typeof import("./src/lib/source")>("./src/lib/source.ts", {
    plugins: [fumadocsMdx()],
    resolve: { tsconfigPaths: true },
  })
).module;
nitroRoutes.push("/docs/sitemap.xml");

// llms() names its index files at the root; this app serves them under /docs.
nitroRoutes.push(
  ...(await docsLlms.files()).map((file) => {
    if (file === "/llms.txt" || file === "/llms-full.txt") return `/docs${file}`;
    return file;
  }),
);

export default defineConfig({
  // getsbx.com/docs* reaches this app, so what it serves lives under /docs. TanStack Start's cache of
  // prerendered loader data stays at /__tsr, a path it fixes; Cloudflare routes that here too.
  build: {
    assetsDir: "docs/assets",
    // React and the search engine in chunks of their own stay cached across deploys and keep each
    // file under 250 KB.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react",
              // Not react-dom/server, which fumadocs imports only on demand.
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/](?!server|cjs[\\/]react-dom-server)/,
            },
            { name: "search", test: /[\\/]node_modules[\\/]zbsearch[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    port: 3000,
  },
  plugins: [
    fumadocsMdx(),
    tailwindcss(),
    tanstackStart({
      spa: {
        enabled: true,
        prerender: {
          outputPath: "/docs/_shell",
          enabled: true,
          crawlLinks: true,
        },
      },

      pages: [
        {
          path: "/docs",
        },
        {
          path: "/docs/api/search.json",
        },
        {
          path: "/docs/404",
        },
      ],
    }),
    react(),
    // please see https://tanstack.com/start/latest/docs/framework/react/guide/hosting#nitro for guides on hosting
    nitro({
      // Workers Builds sets WORKERS_CI, which makes Nitro pick its Cloudflare preset; that preset
      // rewrites wrangler.jsonc and can't parse its trailing commas. The Worker serves only the
      // prerendered files, which need a Node server to render.
      preset: "node-server",
      prerender: { routes: nitroRoutes },
    }),
  ],
  resolve: {
    tsconfigPaths: true,
    alias: {
      tslib: "tslib/tslib.es6.js",
    },
  },
});
