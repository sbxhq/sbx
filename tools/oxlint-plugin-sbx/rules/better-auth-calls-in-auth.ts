import { defineRule } from "@oxlint/plugins";

const CALL_FAILED = "BetterAuthCallFailed";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Only apps/server/src/auth/ wraps Better Auth's promises, so BetterAuthCallFailed is imported nowhere else.",
    },
  },
  create(context) {
    return {
      ImportSpecifier(node) {
        const { imported } = node;
        if (imported.type === "Identifier" && imported.name !== CALL_FAILED) return;
        if (imported.type !== "Identifier" && imported.value !== CALL_FAILED) return;
        context.report({
          node,
          message:
            `Only apps/server/src/auth/ calls Better Auth, so only it imports ${CALL_FAILED}. ` +
            "Add an Effect for this call to the Auth service (built on betterAuthCall in Auth.ts) and use it here.",
        });
      },
    };
  },
});
