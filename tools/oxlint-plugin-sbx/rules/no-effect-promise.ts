import { defineRule } from "@oxlint/plugins";

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow Effect.promise, which treats a rejection as a defect." },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (node.object.type !== "Identifier" || node.object.name !== "Effect") return;
        if (node.property.type !== "Identifier" || node.property.name !== "promise") return;
        context.report({
          node,
          message:
            "Use Effect.tryPromise: Effect.promise is only for promises that can never reject. " +
            "Map the rejection to a typed error the caller can act on, or `Effect.orDie` it.",
        });
      },
    };
  },
});
