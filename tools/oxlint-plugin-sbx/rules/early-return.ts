import { defineRule } from "@oxlint/plugins";

type Node = { readonly type: string; readonly [key: string]: unknown };

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "type" in value;

const statementsOf = (node: unknown): ReadonlyArray<Node> => {
  if (!isNode(node)) return [];
  if (node.type !== "BlockStatement") return [node];
  const body = node["body"];
  if (!Array.isArray(body)) return [];
  return body.filter(isNode);
};

const exits = (node: unknown) => {
  const last = statementsOf(node).at(-1);
  return last?.type === "ReturnStatement" || last?.type === "ThrowStatement";
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Return early instead of nesting a branch of several steps inside a branch that returns.",
    },
  },
  create(context) {
    return {
      IfStatement(node) {
        if (node.alternate !== null || !exits(node.consequent)) return;
        const nestedIf = statementsOf(node.consequent).find(
          (statement) =>
            statement.type === "IfStatement" &&
            statement["alternate"] === null &&
            exits(statement["consequent"]) &&
            statementsOf(statement["consequent"]).length > 1,
        );
        if (nestedIf === undefined) return;
        context.report({
          node,
          message:
            "Return early instead of nesting: answer the simpler case first (invert a condition and " +
            "return), so each returning if stays at the top level of the function.",
        });
      },
    };
  },
});
