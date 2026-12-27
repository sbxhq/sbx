import { defineRule, type ESTree } from "@oxlint/plugins";

const lowerFirst = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);

const BUILT_IN_TYPES = new Set([
  "Array",
  "ArrayBuffer",
  "Blob",
  "Date",
  "Error",
  "File",
  "FormData",
  "Function",
  "Headers",
  "Map",
  "Object",
  "Promise",
  "ReadonlyArray",
  "RegExp",
  "Request",
  "Response",
  "Set",
  "URL",
  "Uint8Array",
]);

/** Qualified (`DateTime.Utc`), generic and built-in types are left alone. */
export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Name a parameter after its type." },
  },
  create(context) {
    const check = (node: ESTree.Node) => {
      // A parameter with a default value (`path: SecretPath = …`) keeps its name on the left.
      let parameter = node;
      if (parameter.type === "AssignmentPattern") parameter = parameter.left;
      if (parameter.type !== "Identifier") return;
      const annotation = parameter.typeAnnotation?.typeAnnotation;
      if (annotation?.type !== "TSTypeReference") return;
      if (annotation.typeName.type !== "Identifier" || annotation.typeArguments) return;
      const typeName = annotation.typeName.name;
      // A single letter is a type parameter (`S`), not a named type.
      if (!/^[A-Z][A-Za-z0-9]+$/u.test(typeName) || BUILT_IN_TYPES.has(typeName)) return;
      const { name } = parameter;
      if (name === lowerFirst(typeName) || name.endsWith(typeName)) return;
      context.report({
        node: parameter,
        message:
          `Name the parameter after its type: \`${lowerFirst(typeName)}: ${typeName}\`, or a ` +
          `name that ends with \`${typeName}\` when it needs a qualifier.`,
      });
    };
    const checkAll = (node: ESTree.ArrowFunctionExpression | ESTree.Function) => {
      for (const parameter of node.params) check(parameter);
    };
    return {
      FunctionDeclaration: checkAll,
      FunctionExpression: checkAll,
      ArrowFunctionExpression: checkAll,
    };
  },
});
