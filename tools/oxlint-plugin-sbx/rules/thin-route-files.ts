import { defineRule, type ESTree } from "@oxlint/plugins";

const ROUTE_FILE = /[\\/]src[\\/]routes[\\/]/u;

const declarationOf = (
  statement: ESTree.Statement | ESTree.Directive | ESTree.ModuleDeclaration,
) => {
  if (statement.type === "ExportNamedDeclaration") return statement.declaration;
  return statement;
};

const isComponent = (declarator: ESTree.VariableDeclarator) =>
  declarator.id.type === "Identifier" &&
  /^[A-Z]/u.test(declarator.id.name) &&
  (declarator.init?.type === "ArrowFunctionExpression" ||
    declarator.init?.type === "FunctionExpression");

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep route files to the Route and one page component; everything else lives in a feature folder.",
    },
  },
  create(context) {
    return {
      Program(program) {
        if (!ROUTE_FILE.test(context.filename) || context.filename.endsWith("routeTree.gen.ts")) {
          return;
        }
        let components = 0;
        const countComponent = (node: ESTree.Node) => {
          components += 1;
          if (components === 1) return;
          context.report({
            node,
            message:
              "A route file has one page component. Move this into a feature folder (src/<feature>/) and import it.",
          });
        };
        for (const statement of program.body) {
          const declaration = declarationOf(statement);
          if (declaration?.type === "FunctionDeclaration") {
            countComponent(declaration);
            continue;
          }
          if (declaration?.type !== "VariableDeclaration") continue;
          for (const declarator of declaration.declarations) {
            if (declarator.id.type === "Identifier" && declarator.id.name === "Route") continue;
            if (isComponent(declarator)) {
              countComponent(declarator);
              continue;
            }
            context.report({
              node: declarator,
              message:
                "A route file only declares Route and its page component. Move this into a feature folder (src/<feature>/) and import it.",
            });
          }
        }
      },
    };
  },
});
