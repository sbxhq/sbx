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
]);

const STORAGE_SUFFIX = /[a-z](Row|Rows)$/u;

const isVague = (name: string) => VAGUE.has(name) || STORAGE_SUFFIX.test(name);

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
    docs: { description: "Disallow variable names that don't say what the value is." },
  },
  create(context) {
    return {
      VariableDeclarator(node) {
        for (const name of boundNames(node.id)) {
          if (!isVague(name.name)) continue;
          context.report({
            node: name,
            message: `"${name.name}" doesn't say what this is. Name it after the value, not where it came from: sandbox, pausedSandboxes, pendingInvitation.`,
          });
        }
      },
    };
  },
});
