import { defineRule } from "@oxlint/plugins";

const DATA_ERRORS = new Set(["TaggedError", "Error"]);

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow Data.TaggedError and Data.Error; errors are Schemas." },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (node.object.type !== "Identifier" || node.object.name !== "Data") return;
        if (node.property.type !== "Identifier" || !DATA_ERRORS.has(node.property.name)) return;
        context.report({
          node,
          message:
            "Define errors with Schema.TaggedError, as Effect's guide does, so any of them can " +
            "cross a boundary (HTTP, a workflow, a log) without being rewritten.",
        });
      },
    };
  },
});
