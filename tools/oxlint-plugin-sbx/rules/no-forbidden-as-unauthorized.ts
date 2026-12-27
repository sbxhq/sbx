import { defineRule, type ESTree } from "@oxlint/plugins";

const FORBIDDEN = 403;

const isForbiddenLiteral = (node: ESTree.Node) =>
  node.type === "Literal" && node.value === FORBIDDEN;

/**
 * Whether `test` holds a 403 check that decides on its own: `status === 403`, or one in an `||`
 * chain, or `[401, 403].includes(status)`. A 403 joined with `&&` to another condition
 * (`status === 403 && isKeyRefusal(code)`) is narrowed by it, so it passes.
 */
const testsForbiddenAlone = (test: ESTree.Node): boolean => {
  if (test.type === "LogicalExpression") {
    if (test.operator !== "||") return false;
    return testsForbiddenAlone(test.left) || testsForbiddenAlone(test.right);
  }
  if (test.type === "BinaryExpression") {
    if (test.operator !== "===" && test.operator !== "==") return false;
    return isForbiddenLiteral(test.left) || isForbiddenLiteral(test.right);
  }
  if (test.type === "CallExpression") {
    const { callee } = test;
    return (
      callee.type === "MemberExpression" &&
      callee.property.type === "Identifier" &&
      callee.property.name === "includes" &&
      callee.object.type === "ArrayExpression" &&
      callee.object.elements.some((element) => element !== null && isForbiddenLiteral(element))
    );
  }
  return false;
};

/** Whether `switchCase` is `case 403:`, or falls through from one into its consequent. */
const isForbiddenCaseGroup = (switchCase: ESTree.SwitchCase) => {
  const { parent } = switchCase;
  if (parent.type !== "SwitchStatement") return false;
  const index = parent.cases.indexOf(switchCase);
  for (let earlier = index; earlier >= 0; earlier -= 1) {
    const candidate = parent.cases[earlier];
    if (candidate === undefined) return false;
    if (earlier !== index && candidate.consequent.length > 0) return false;
    if (candidate.test !== null && isForbiddenLiteral(candidate.test)) return true;
  }
  return false;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow mapping HTTP 403 to the `unauthorized` failure, which marks a working key rejected.",
    },
  },
  create(context) {
    const reported = new Set<ESTree.Node>();
    const report = (node: ESTree.Node) => {
      if (reported.has(node)) return;
      reported.add(node);
      context.report({
        node,
        message:
          "A 403 refuses this call, not the key: map it to `rejected` (or the vendor's own meaning). " +
          "`unauthorized` marks the connection's or account's key rejected. Count a 403 as " +
          "`unauthorized` only where the answer says the key itself is refused, with a named check " +
          "joined by `&&` (`status === 403 && isKeyRefusal(code)`).",
      });
    };
    return {
      Literal(node) {
        if (node.value !== "unauthorized") return;
        let child: ESTree.Node = node;
        let ancestor: ESTree.Node | null = node.parent;
        while (ancestor !== null) {
          if (
            ancestor.type === "IfStatement" &&
            ancestor.consequent === child &&
            testsForbiddenAlone(ancestor.test)
          ) {
            report(ancestor.test);
          }
          if (ancestor.type === "SwitchCase" && isForbiddenCaseGroup(ancestor)) {
            report(ancestor);
          }
          child = ancestor;
          ancestor = ancestor.parent;
        }
      },
    };
  },
});
