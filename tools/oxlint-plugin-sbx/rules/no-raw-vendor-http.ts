import { defineRule, type ESTree } from "@oxlint/plugins";

type AllowedFolder = {
  readonly path: string;
  readonly reason: string;
};

/** A URL whose host is an API's (`api.`, `api-`, `-api.`) or whose path starts with `/api/`. */
const VENDOR_API_URL = /https?:\/\/(?<host>[a-z0-9.-]+)(?<path>\/[^\s"'`]*)?/giu;

const isApiHost = (host: string) =>
  host
    .split(".")
    .some((label) => label === "api" || label.startsWith("api-") || label.endsWith("-api"));

const vendorApiUrlIn = (text: string) => {
  for (const match of text.matchAll(VENDOR_API_URL)) {
    const host = match.groups?.host ?? "";
    const path = match.groups?.path ?? "";
    // A vendor's host has a public domain; localhost and addresses are sbx's own.
    if (!/\.[a-z]{2,}$/iu.test(host)) continue;
    if (isApiHost(host) || path.startsWith("/api/")) return match[0];
  }
  return undefined;
};

/** The `allow` option's entries that give a path and a reason; one without a reason allows nothing. */
const allowedFoldersOf = (options: ReadonlyArray<unknown>): ReadonlyArray<AllowedFolder> => {
  const [first] = options;
  if (typeof first !== "object" || first === null || !("allow" in first)) return [];
  const { allow } = first;
  if (!Array.isArray(allow)) return [];
  return allow.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    if (!("path" in entry) || !("reason" in entry)) return [];
    const { path, reason } = entry;
    if (typeof path !== "string" || typeof reason !== "string" || reason.trim() === "") return [];
    return [{ path, reason }];
  });
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow calling a vendor's API by hand at a literal URL instead of through its @distilled.cloud package.",
    },
    schema: [
      {
        type: "object",
        properties: {
          allow: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string", minLength: 1 },
                reason: { type: "string", minLength: 1 },
              },
              required: ["path", "reason"],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/");
    if (allowedFoldersOf(context.options).some((folder) => filename.includes(folder.path))) {
      return {};
    }
    const check = (node: ESTree.Node, text: string) => {
      const url = vendorApiUrlIn(text);
      if (url === undefined) return;
      context.report({
        node,
        message:
          `${url} calls a vendor's API by hand. Call it through the vendor's @distilled.cloud ` +
          "package (`npm view @distilled.cloud/<vendor>`), whose typed errors the call layer " +
          "maps. If distilled has no package or lacks these calls, add this folder to " +
          "sbx/no-raw-vendor-http's `allow` in vite.config.ts with the reason.",
      });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
});
