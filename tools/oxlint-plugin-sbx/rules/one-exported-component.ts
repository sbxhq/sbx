import * as Path from "node:path";

import { defineRule, type ESTree } from "@oxlint/plugins";

const COMPONENT_NAME = /^[A-Z]/u;

const componentNameForFile = (filename: string) =>
  Path.basename(filename, ".tsx")
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");

const exportedComponents = (
  statement: ESTree.Statement | ESTree.Directive | ESTree.ModuleDeclaration,
) => {
  if (statement.type !== "ExportNamedDeclaration") return [];
  const declaration = statement.declaration;
  if (declaration?.type === "FunctionDeclaration" && declaration.id !== null) {
    if (!COMPONENT_NAME.test(declaration.id.name)) return [];
    return [declaration.id];
  }
  if (declaration?.type !== "VariableDeclaration") return [];
  return declaration.declarations.flatMap((declarator) => {
    if (declarator.id.type !== "Identifier" || !COMPONENT_NAME.test(declarator.id.name)) return [];
    const init = declarator.init;
    if (init?.type !== "ArrowFunctionExpression" && init?.type !== "FunctionExpression") return [];
    return [declarator.id];
  });
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Export one component per .tsx file, named after the file; unexported helper components may stay.",
    },
  },
  create(context) {
    return {
      Program(program) {
        if (!context.filename.endsWith(".tsx")) return;
        const expected = componentNameForFile(context.filename);
        const exported = program.body.flatMap(exportedComponents);
        for (const [index, name] of exported.entries()) {
          if (index > 0) {
            context.report({
              node: name,
              message:
                "Export one component per file. Move this one into its own file, or stop exporting it if only this file uses it.",
            });
            continue;
          }
          // A name keeps its own capitals: `github-mark.tsx` exports `GitHubMark`.
          if (name.name.toLowerCase() === expected.toLowerCase()) continue;
          context.report({
            node: name,
            message: `The exported component should be named after the file: ${expected}. Rename one of them.`,
          });
        }
      },
    };
  },
});
