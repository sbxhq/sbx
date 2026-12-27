import { defineRule } from "@oxlint/plugins";

const TS_DIRECTIVE = /^\s*\*?\s*@ts-(?:expect-error|ignore|nocheck)(?![\w-])(.*)$/su;

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Require a reason on every lint or type-checker suppression." },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Program() {
        for (const directive of sourceCode.getDisableDirectives().directives) {
          if (directive.type === "enable" || directive.justification?.trim()) continue;
          context.report({
            loc: directive.node.loc,
            message: "Say why: end the directive with `-- reason`.",
          });
        }
        for (const comment of sourceCode.getAllComments()) {
          const after = TS_DIRECTIVE.exec(comment.value)?.[1];
          if (after === undefined || after.replace(/^[\s:-]+/u, "").trim()) continue;
          context.report({
            loc: comment.loc,
            message: "Say why: write the reason after the directive.",
          });
        }
      },
    };
  },
});
