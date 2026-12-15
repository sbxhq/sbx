import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import babel from "@rolldown/plugin-babel";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite-plus";

export default defineConfig(({ mode }) => {
  const server = loadEnv(mode, import.meta.dirname, "").SBX_SERVER_URL ?? "http://127.0.0.1:8080";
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
    server: {
      host: "127.0.0.1",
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
