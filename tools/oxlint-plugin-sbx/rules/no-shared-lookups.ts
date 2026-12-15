import { defineRule } from "@oxlint/plugins";

const SHARED_CACHES = ["cached", "cachedWithTTL", "cachedInvalidateWithTTL", "cachedFunction"];

const message =
  "On Workers an invocation that waits on a lookup another invocation started is cancelled as " +
  "hung. Use makeSettledCache or cachedSettled from apps/server/src/cache/settledCache.ts, which " +
  "share only finished lookups.";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Disallow caches that share a lookup still in flight between invocations.",
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (node.source.value === "effect/Cache") context.report({ node, message });
      },
      MemberExpression(node) {
        if (node.object.type !== "Identifier" || node.object.name !== "Effect") return;
        if (node.property.type !== "Identifier") return;
        if (!SHARED_CACHES.includes(node.property.name)) return;
        context.report({ node, message });
      },
    };
  },
});
