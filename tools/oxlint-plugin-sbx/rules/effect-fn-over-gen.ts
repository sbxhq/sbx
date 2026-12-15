import { defineRule, type ESTree } from "@oxlint/plugins";

const isEffectGen = (node: ESTree.Node | null | undefined): boolean =>
  node?.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  node.callee.object.type === "Identifier" &&
  node.callee.object.name === "Effect" &&
  node.callee.property.type === "Identifier" &&
  node.callee.property.name === "gen";

const returnsOnlyEffectGen = (body: ESTree.Node): boolean => {
  if (isEffectGen(body)) return true;
  if (body.type !== "BlockStatement" || body.body.length !== 1) return false;
  const [statement] = body.body;
  return statement?.type === "ReturnStatement" && isEffectGen(statement.argument);
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Write a function that returns an Effect with Effect.fn." },
  },
  create(context) {
    const check = (node: ESTree.ArrowFunctionExpression | ESTree.Function) => {
      if (node.body === null || !returnsOnlyEffectGen(node.body)) return;
      context.report({
        node,
        message:
          'Don\'t wrap Effect.gen in a function: use Effect.fn("Name")(function* (args) { … }) ' +
          "for a traced function, or Effect.fnUntraced. Effect.gen stays for a single Effect value.",
      });
    };
    return {
      ArrowFunctionExpression: check,
      FunctionDeclaration: check,
      FunctionExpression: check,
    };
  },
});
