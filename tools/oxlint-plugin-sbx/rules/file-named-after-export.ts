import * as Path from "node:path";

import { defineRule, type ESTree } from "@oxlint/plugins";

const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/u;

const declaredNames = (declaration: ESTree.Node | null | undefined): Array<string> => {
  if (declaration === null || declaration === undefined) return [];
  if (declaration.type === "VariableDeclaration") {
    return declaration.declarations.flatMap((declarator) => {
      if (declarator.id.type !== "Identifier") return [];
      return [declarator.id.name];
    });
  }
  if (
    (declaration.type === "ClassDeclaration" ||
      declaration.type === "FunctionDeclaration" ||
      declaration.type === "TSTypeAliasDeclaration" ||
      declaration.type === "TSInterfaceDeclaration") &&
    declaration.id !== null
  ) {
    return [declaration.id.name];
  }
  return [];
};

const exportedNames = (statement: ESTree.Node): Array<string> => {
  if (statement.type !== "ExportNamedDeclaration") return [];
  const specified = statement.specifiers.flatMap((specifier) => {
    if (specifier.exported.type !== "Identifier") return [];
    return [specifier.exported.name];
  });
  return [...declaredNames(statement.declaration), ...specified];
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "A PascalCase .ts file exports a binding with its own name." },
  },
  create(context) {
    return {
      Program(program) {
        const name = Path.basename(context.filename, ".ts");
        if (!context.filename.endsWith(".ts") || !PASCAL_CASE.test(name)) return;
        if (program.body.some((statement) => exportedNames(statement).includes(name))) return;
        context.report({
          node: program,
          message:
            `${name}.ts exports nothing named ${name}. Name the file after its main export, ` +
            "or give a file of several related exports a lowercase noun (schema.ts, errors.ts).",
        });
      },
    };
  },
});
