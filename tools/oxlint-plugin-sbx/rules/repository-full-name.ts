import { defineRule, type ESTree } from "@oxlint/plugins";

/** `owner` itself, or a property `owner` of something (`repository.owner`). */
const isNamed = (expression: ESTree.Node | undefined, name: string) => {
  if (expression === undefined) return false;
  if (expression.type === "Identifier") return expression.name === name;
  return (
    expression.type === "MemberExpression" &&
    !expression.computed &&
    expression.property.type === "Identifier" &&
    expression.property.name === name
  );
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Write a repository's owner/name with fullNameOf, not by hand." },
  },
  create(context) {
    const report = (node: ESTree.Node) =>
      context.report({
        node,
        message:
          "Write a repository's owner/name with `fullNameOf(repository)` from @sbx/contract, " +
          "not by joining its owner and name.",
      });
    // `{repository.owner}/{repository.name}` in JSX.
    const checkChildren = (node: ESTree.JSXElement | ESTree.JSXFragment) => {
      node.children.forEach((child, index) => {
        const between = node.children[index + 1];
        const after = node.children[index + 2];
        if (child.type !== "JSXExpressionContainer" || !isNamed(child.expression, "owner")) return;
        if (between?.type !== "JSXText" || between.value !== "/") return;
        if (after?.type !== "JSXExpressionContainer" || !isNamed(after.expression, "name")) return;
        report(child);
      });
    };
    return {
      JSXElement: checkChildren,
      JSXFragment: checkChildren,
      TemplateLiteral(node) {
        node.expressions.forEach((expression, index) => {
          const between = node.quasis[index + 1];
          if (!isNamed(expression, "owner") || between?.value.raw !== "/") return;
          if (!isNamed(node.expressions[index + 1], "name")) return;
          report(expression);
        });
      },
    };
  },
});
