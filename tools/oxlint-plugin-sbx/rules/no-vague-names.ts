import { defineRule, type ESTree } from "@oxlint/plugins";

const VAGUE = new Set([
  "found",
  "result",
  "results",
  "res",
  "ret",
  "data",
  "item",
  "items",
  "obj",
  "tmp",
  "temp",
  "info",
  "stuff",
  "thing",
  "row",
  "rows",
  "taken",
  "stored",
  "checked",
  "written",
  "removed",
  "outcome",
  "change",
]);

const STORAGE_SUFFIX = /[a-z](Row|Rows)$/u;

const isVague = (name: string) => VAGUE.has(name) || STORAGE_SUFFIX.test(name);

/** `outcome: Outcome` says what the value is through its type, as sbx/parameter-named-after-type asks. */
const namedAfterItsType = (identifier: Extract<ESTree.Node, { type: "Identifier" }>) => {
  const annotation = identifier.typeAnnotation?.typeAnnotation;
  if (annotation?.type !== "TSTypeReference" || annotation.typeName.type !== "Identifier") {
    return false;
  }
  const typeName = annotation.typeName.name;
  return typeName.charAt(0).toLowerCase() + typeName.slice(1) === identifier.name;
};

const boundNames = (
  pattern: ESTree.Node | null,
): Array<Extract<ESTree.Node, { type: "Identifier" }>> => {
  if (pattern === null) return [];
  if (pattern.type === "Identifier") return [pattern];
  if (pattern.type === "AssignmentPattern") return boundNames(pattern.left);
  if (pattern.type === "RestElement") return boundNames(pattern.argument);
  if (pattern.type === "ArrayPattern") return pattern.elements.flatMap(boundNames);
  if (pattern.type !== "ObjectPattern") return [];
  return pattern.properties.flatMap((property) => {
    if (property.type === "RestElement") return boundNames(property.argument);
    return boundNames(property.value);
  });
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Disallow variable and parameter names that don't say what the value is.",
    },
  },
  create(context) {
    const check = (pattern: ESTree.Node | null) => {
      for (const name of boundNames(pattern)) {
        if (!isVague(name.name) || namedAfterItsType(name)) continue;
        context.report({
          node: name,
          message: `"${name.name}" doesn't say what this is. Name it after the value, not where it came from: sandbox, pausedSandboxes, pendingInvitation.`,
        });
      }
    };
    const checkParameters = (node: ESTree.ArrowFunctionExpression | ESTree.Function) => {
      for (const parameter of node.params) check(parameter);
    };
    return {
      VariableDeclarator(node) {
        check(node.id);
      },
      FunctionDeclaration: checkParameters,
      FunctionExpression: checkParameters,
      ArrowFunctionExpression: checkParameters,
      CatchClause(node) {
        check(node.param);
      },
    };
  },
});
