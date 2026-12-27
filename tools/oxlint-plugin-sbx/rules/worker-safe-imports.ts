import { defineRule, type ESTree } from "@oxlint/plugins";

const NODE_ONLY = new Set(["net", "fs", "fs/promises", "child_process", "os", "http", "https"]);
/** Packages, with their subpaths, that need Node or Bun's own APIs. */
const RUNTIME_PACKAGES = ["ssh2", "hono", "@effect/platform-node", "@effect/platform-bun"];

const isPackageOrSubpath = (source: string, packageName: string) =>
  source === packageName || source.startsWith(`${packageName}/`);

const reasonOf = (source: string) => {
  if (NODE_ONLY.has(source.replace(/^node:/u, ""))) {
    return "workerd has no sockets, files, processes or servers from Node. Use Effect's HttpClient, http/webSockets.ts or ProviderClient.exec";
  }
  if (source === "bun" || source.startsWith("bun:")) {
    return "Bun's APIs don't exist in workerd. Use Effect's modules";
  }
  const runtimePackage = RUNTIME_PACKAGES.find((packageName) =>
    isPackageOrSubpath(source, packageName),
  );
  if (runtimePackage === undefined) return undefined;
  return `${runtimePackage} needs Node or Bun. Routes are Effect's HttpRouter, SSH is the CLI's through the relay, and the runtime is the Worker's (worker.ts)`;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "The server runs in workerd: it imports no Node-only built-in and no package that needs Node or Bun.",
    },
  },
  create(context) {
    const check = (source: ESTree.Node | null | undefined) => {
      if (source?.type !== "Literal" || typeof source.value !== "string") return;
      const reason = reasonOf(source.value);
      if (reason === undefined) return;
      context.report({
        node: source,
        message: `"${source.value}" doesn't run in the Worker: ${reason}. A script run by Bun (database/initialize.ts) is exempt in vite.config.ts.`,
      });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
    };
  },
});
