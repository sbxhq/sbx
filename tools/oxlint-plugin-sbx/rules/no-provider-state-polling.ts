import { defineRule, type ESTree } from "@oxlint/plugins";

const REPEATS = new Set(["repeat", "retry", "repeatOrElse", "retryOrElse"]);
const CONDITIONS = new Set(["until", "while"]);
const READS_STATE = /state|status|running/iu;

const memberOf = (callee: ESTree.Node, object: string) => {
  if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier") return undefined;
  if (callee.object.name !== object || callee.property.type !== "Identifier") return undefined;
  return callee.property.name;
};

const keyName = (property: ESTree.ObjectProperty) => {
  if (property.key.type === "Identifier") return property.key.name;
  if (property.key.type === "Literal") return String(property.key.value);
  return undefined;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "A provider client never waits for a VM's state itself; the operation's wait reads state() again.",
    },
  },
  create(context) {
    const report = (condition: ESTree.Node) => {
      if (!READS_STATE.test(context.sourceCode.getText(condition))) return;
      context.report({
        node: condition,
        message:
          "A provider client never waits for a state itself: return once the provider has the request, " +
          "and let the operation wait for the state (waitForProvider in workflow/signals.ts reads state() again). " +
          "Polling a build, a snapshot or a command isn't a VM's state: keep it with a suppression that says which.",
      });
    };
    return {
      CallExpression(node) {
        if (memberOf(node.callee, "Schedule") === "while") {
          for (const argument of node.arguments) {
            if (
              argument.type === "ArrowFunctionExpression" ||
              argument.type === "FunctionExpression"
            ) {
              report(argument);
            }
          }
          return;
        }
        const repeat = memberOf(node.callee, "Effect");
        if (repeat === undefined || !REPEATS.has(repeat)) return;
        for (const argument of node.arguments) {
          if (argument.type !== "ObjectExpression") continue;
          for (const property of argument.properties) {
            if (property.type !== "Property") continue;
            const key = keyName(property);
            if (key !== undefined && CONDITIONS.has(key)) report(property.value);
          }
        }
      },
    };
  },
});
