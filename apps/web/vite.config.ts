import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite-plus";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, "");
  const server = env.SBX_SERVER_URL ?? "http://127.0.0.1:8080";
  // In a sandbox a preview reaches the dev server through the provider, under the provider's host.
  const reachedRemotely = env.WEB_REACHED_REMOTELY === "true";
  return {
    plugins: [
      tanstackRouter({ target: "react", autoCodeSplitting: true, addExtensions: true }),
      react(),
      babel({
        parserOpts: { plugins: ["typescript", "jsx"] },
        presets: [reactCompilerPreset()],
      }),
      tailwindcss(),
    ],
    resolve: {
      alias: { "@": `${import.meta.dirname}/src` },
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              // Route loaders import every feature's queries, and those import small contract
              // modules: one chunk for them all, not a request each before the first paint.
              {
                name: "queries",
                test: /apps\/web\/src\/[^/]+\/use-[^/]+\.ts$|packages\/contract\/src\/(ids|sandbox\/states|[^/]+\/fields|organization\/roles)\.ts$/,
              },
            ],
          },
        },
      },
    },
    server: {
      host: reachedRemotely || "127.0.0.1",
      allowedHosts: reachedRemotely || [],
      port: 5173,
      strictPort: true,
      proxy: {
        // `sbx ssh` reaches a sandbox over a WebSocket on /api, through this origin as in production.
        "/api": { target: server, ws: true },
        "/health": server,
      },
    },
  };
});
