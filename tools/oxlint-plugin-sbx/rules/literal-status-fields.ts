import { defineRule, type ESTree } from "@oxlint/plugins";

/** Names of fields that hold one of a fixed set of words: a status, a state, a phase, a kind. */
const isStatusName = (name: string) =>
  /^(?:status|state|phase|kind|type)$/u.test(name) ||
  /(?:_status|_state|Status|State)$/u.test(name);

const isSchemaMember = (node: ESTree.Node, name: string) =>
  node.type === "MemberExpression" &&
  !node.computed &&
  node.object.type === "Identifier" &&
  node.object.name === "Schema" &&
  node.property.type === "Identifier" &&
  node.property.name === name;

const WRAPPERS = ["optional", "optionalKey", "NullOr", "NullishOr", "UndefinedOr"];

/** `Schema.String`, also inside `Schema.optional(…)` and the other wrappers that add no check. */
const isLooseString = (node: ESTree.Node): boolean => {
  if (isSchemaMember(node, "String")) return true;
  if (node.type !== "CallExpression" || node.arguments.length !== 1) return false;
  const [argument] = node.arguments;
  if (argument === undefined || argument.type === "SpreadElement") return false;
  return (
    WRAPPERS.some((wrapper) => isSchemaMember(node.callee, wrapper)) && isLooseString(argument)
  );
};

const keyNameOf = (property: ESTree.Node) => {
  if (property.type !== "Property" || property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  if (property.key.type === "Literal" && typeof property.key.value === "string")
    return property.key.value;
  return undefined;
};

/** The field name `value.name` reads, or none. */
const readFieldOf = (node: ESTree.Node): string | undefined => {
  if (node.type === "ChainExpression") return readFieldOf(node.expression);
  if (node.type === "LogicalExpression" && node.operator === "??") return readFieldOf(node.left);
  if (node.type !== "MemberExpression" || node.computed) return undefined;
  if (node.property.type !== "Identifier") return undefined;
  return node.property.name;
};

const isStringLiteral = (node: ESTree.Node) =>
  (node.type === "Literal" && typeof node.value === "string") ||
  (node.type === "TemplateLiteral" && node.expressions.length === 0);

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Decode a status, state, phase or kind field as Schema.Literals when the code compares it to words.",
    },
  },
  create(context) {
    const looseFields: Array<{ readonly name: string; readonly node: ESTree.Node }> = [];
    const comparedFields: Array<string> = [];
    const noteCompared = (node: ESTree.Node) => {
      const field = readFieldOf(node);
      if (field !== undefined) comparedFields.push(field);
    };
    return {
      Property(node) {
        if (node.parent?.type !== "ObjectExpression") return;
        const name = keyNameOf(node);
        if (name === undefined || !isStatusName(name) || !isLooseString(node.value)) return;
        looseFields.push({ name, node });
      },
      BinaryExpression(node) {
        if (!["===", "!==", "==", "!="].includes(node.operator)) return;
        if (isStringLiteral(node.right)) noteCompared(node.left);
        if (isStringLiteral(node.left)) noteCompared(node.right);
      },
      SwitchStatement(node) {
        if (
          node.cases.some(
            (switchCase) => switchCase.test !== null && isStringLiteral(switchCase.test),
          )
        )
          noteCompared(node.discriminant);
      },
      CallExpression(node) {
        const { callee } = node;
        const [argument] = node.arguments;
        if (callee.type !== "MemberExpression" || callee.computed || argument === undefined) return;
        if (callee.property.type !== "Identifier" || callee.property.name !== "includes") return;
        if (callee.object.type !== "ArrayExpression") return;
        if (!callee.object.elements.some((element) => element !== null && isStringLiteral(element)))
          return;
        if (argument.type !== "SpreadElement") noteCompared(argument);
      },
      "Program:exit"() {
        for (const looseField of looseFields) {
          if (!comparedFields.includes(looseField.name)) continue;
          context.report({
            node: looseField.node,
            message:
              `\`${looseField.name}\` is compared to words, so decode it as ` +
              "`Schema.Literals([...])` (or a constant's values) and compare it by name; a value " +
              "outside the list then fails the decode instead of slipping through as a string. " +
              "When the other side documents an open set, suppress this with that reason.",
          });
        }
      },
    };
  },
});
