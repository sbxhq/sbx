import { defineRule } from "@oxlint/plugins";

type Node = { readonly type: string; readonly [key: string]: unknown };

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "type" in value;

/** A name written in the code: a string literal, or a constant's member like `SandboxStates.Updating`. */
const isFixedName = (element: unknown) => {
  if (!isNode(element)) return false;
  if (element.type === "Literal") return typeof element.value === "string";
  return element.type === "MemberExpression" && element.computed === false;
};

const isFixedNames = (argumentNode: Node) => {
  if (argumentNode.type !== "ArrayExpression" || !Array.isArray(argumentNode.elements))
    return false;
  const elements: ReadonlyArray<unknown> = argumentNode.elements;
  if (elements.length === 0) return false;
  return elements.every(
    (element) =>
      isFixedName(element) ||
      (isNode(element) &&
        element.type === "ArrayExpression" &&
        Array.isArray(element.elements) &&
        isFixedName(element.elements[0])),
  );
};

/** `Object.entries(record)`: a record's names, looked up by a string. */
const isRecordEntries = (argumentNode: Node) =>
  argumentNode.type === "CallExpression" &&
  isNode(argumentNode.callee) &&
  argumentNode.callee.type === "MemberExpression" &&
  isNode(argumentNode.callee.object) &&
  argumentNode.callee.object.name === "Object" &&
  isNode(argumentNode.callee.property) &&
  argumentNode.callee.property.name === "entries";

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow a Set, Map or searched array of fixed names; they are a type." },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "MemberExpression" || callee.computed) return;
        if (callee.property.type !== "Identifier" || callee.property.name !== "includes") return;
        if (!isNode(callee.object) || !isFixedNames(callee.object)) return;
        context.report({
          node,
          message:
            "A fixed list of names is a type, not an array to search. Use Schema.Literals([...]) " +
            "and check with Schema.is(...), or compare with the constant's members.",
        });
      },
      NewExpression(node) {
        if (node.callee.type !== "Identifier") return;
        if (node.callee.name !== "Set" && node.callee.name !== "Map") return;
        const [argument] = node.arguments;
        if (!isNode(argument)) return;
        if (!isFixedNames(argument) && !isRecordEntries(argument)) return;
        context.report({
          node,
          message:
            "A fixed list of names is a type, not a Set or Map. Use Schema.Literals([...]) and check " +
            "with Schema.is(...); to look a name up in a typed record, decode it with " +
            "Schema.Literals(Record.keys(record)) and index the record.",
        });
      },
    };
  },
});
