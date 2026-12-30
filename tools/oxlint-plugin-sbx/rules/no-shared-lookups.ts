import { defineRule } from "@oxlint/plugins";

const SHARED_CACHES = ["cached", "cachedWithTTL", "cachedInvalidateWithTTL", "cachedFunction"];

const message =
  "On Workers an invocation that waits on a lookup another invocation started is cancelled as " +
  "hung. Use makeSettledCache or cachedSettled from apps/server/src/cache/settledCache.ts, which " +
  "share only finished lookups.";

const semaphoreMessage =
  "On Workers a request can be cancelled without its finalizers, so a permit it held is never given " +
  "back and every later request waits forever. Take a lock in Postgres (pg_advisory_xact_lock), or " +
  "make the semaphore for one invocation and suppress this with that reason.";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Disallow caches and semaphores that make one invocation wait on another.",
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (node.source.value === "effect/Cache") context.report({ node, message });
        if (node.source.value === "effect/Semaphore") {
          context.report({ node, message: semaphoreMessage });
        }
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
