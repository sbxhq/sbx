import { defineRule } from "@oxlint/plugins";

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow the satisfies operator." },
  },
  create(context) {
    return {
      TSSatisfiesExpression(node) {
        context.report({
          node,
          message:
            "Don't use satisfies. Let the place that uses the value check its type (a handler, a " +
            "schema, a typed parameter), or annotate the variable.",
        });
      },
    };
  },
});
