import { defineRule, type ESTree } from "@oxlint/plugins";

const TIMERS = ["setTimeout", "setInterval"] as const;

const isTimerName = (name: string) => TIMERS.some((timer) => timer === name);

const isTimer = (callee: ESTree.Node) => {
  if (callee.type === "Identifier") return isTimerName(callee.name);
  return (
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    callee.object.name === "globalThis" &&
    callee.property.type === "Identifier" &&
    isTimerName(callee.property.name)
  );
};

const isInsideFunction = (node: ESTree.Node) => {
  let ancestor: ESTree.Node | null = node.parent;
  while (ancestor !== null) {
    if (
      ancestor.type === "FunctionDeclaration" ||
      ancestor.type === "FunctionExpression" ||
      ancestor.type === "ArrowFunctionExpression"
    ) {
      return true;
    }
    ancestor = ancestor.parent;
  }
  return false;
};

const MESSAGE =
  "Effect code doesn't write Promises: make the function an Effect.fn, call a Promise-based " +
  "library through Effect.tryPromise, a callback API through Effect.callback, and wait with " +
  "Effect.sleep or a Schedule instead of a timer. Only code a Promise-based library or the " +
  "Cloudflare glue calls back is written with async.";

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Disallow async functions, await, new Promise and timers in Effect code.",
    },
  },
  create(context) {
    const checkFunction = (node: ESTree.ArrowFunctionExpression | ESTree.Function) => {
      if (node.async) context.report({ node, message: MESSAGE });
    };
    return {
      ArrowFunctionExpression: checkFunction,
      FunctionDeclaration: checkFunction,
      FunctionExpression: checkFunction,
      // An await inside a function is reported with its async function.
      AwaitExpression(node) {
        if (!isInsideFunction(node)) context.report({ node, message: MESSAGE });
      },
      NewExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "Promise") {
          context.report({ node, message: MESSAGE });
        }
      },
      CallExpression(node) {
        if (isTimer(node.callee)) context.report({ node, message: MESSAGE });
      },
    };
  },
});
