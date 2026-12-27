import { defineRule, type ESTree } from "@oxlint/plugins";

const MESSAGE =
  "Don't assert a type. Decode data from outside the program with Effect Schema " +
  "(Schema.decodeUnknown…), or let the type flow from where the value is made.";

const isAsConst = (annotation: ESTree.Node) =>
  annotation.type === "TSTypeReference" &&
  annotation.typeName.type === "Identifier" &&
  annotation.typeName.name === "const";

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow type assertions other than `as const`." },
  },
  create(context) {
    return {
      TSAsExpression(node) {
        if (isAsConst(node.typeAnnotation)) return;
        context.report({ node, message: MESSAGE });
      },
      TSTypeAssertion(node) {
        if (isAsConst(node.typeAnnotation)) return;
        context.report({ node, message: MESSAGE });
      },
    };
  },
});
