import * as Path from "node:path";

import { defineRule, type ESTree } from "@oxlint/plugins";

const PASCAL_CASE = /^[A-Z][A-Za-z0-9]*$/u;
const LOWERCASE_NAME = /^[a-z][A-Za-z0-9-]*$/u;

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

/** A file's exports that run (functions, constants, classes), and each one's name once. */
const exportedValueNames = (program: ESTree.Program): ReadonlySet<string> | undefined => {
  const names = new Set<string>();
  for (const statement of program.body) {
    if (
      statement.type === "ExportDefaultDeclaration" ||
      statement.type === "ExportAllDeclaration"
    ) {
      return undefined;
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    // A re-export (`export { x } from …`) makes the file an index, not one value's home.
    if (statement.source !== null) return undefined;
    if (statement.exportKind === "type") continue;
    const declaration = statement.declaration;
    if (declaration?.type === "TSTypeAliasDeclaration") continue;
    if (declaration?.type === "TSInterfaceDeclaration") continue;
    for (const name of exportedNames(statement)) names.add(name);
  }
  return names;
};

const kebabCase = (name: string) =>
  name
    .replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, "-")
    .replaceAll("_", "-")
    .toLowerCase();

/** `use-link-github.ts` is named after `useLinkGitHub`: word breaks and case aside, they match. */
const sameWords = (fileName: string, exportName: string) =>
  fileName.replaceAll("-", "").toLowerCase() === exportName.replaceAll("_", "").toLowerCase();

/**
 * Names a feature's role, whatever it exports (AGENTS.md, "Where code goes"); `index` and `main`
 * are entry points.
 */
const ROLE_NAMES = new Set([
  "schema",
  "errors",
  "fields",
  "messages",
  "commands",
  "routes",
  "index",
  "main",
]);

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
    docs: {
      description:
        "A PascalCase .ts file exports a binding with its own name; a lowercase one with a single export is named after it.",
    },
  },
  create(context) {
    return {
      Program(program) {
        const name = Path.basename(context.filename, ".ts");
        if (!context.filename.endsWith(".ts")) return;
        if (!PASCAL_CASE.test(name)) {
          // `vite.config.ts` and `schema.ts` are named for their role, not an export.
          if (!LOWERCASE_NAME.test(name) || ROLE_NAMES.has(name)) return;
          const valueNames = exportedValueNames(program);
          if (valueNames === undefined || valueNames.size !== 1) return;
          const [onlyExport = ""] = valueNames;
          if (sameWords(name, onlyExport)) return;
          context.report({
            node: program,
            message:
              `${name}.ts exports only ${onlyExport}. Name the file after it ` +
              `(${onlyExport}.ts, or ${kebabCase(onlyExport)}.ts where files are kebab-case); a ` +
              "lowercase noun (schema.ts, errors.ts) is for a file of several related exports.",
          });
          return;
        }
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
