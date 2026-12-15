import { defineRule, type ESTree } from "@oxlint/plugins";

/** The identifier an expression starts from: `Schema` in `Schema.Struct({…}).pipe(…)`. */
const rootName = (node: ESTree.Node | null | undefined): string | undefined => {
  if (node === null || node === undefined) return undefined;
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression") return rootName(node.object);
  if (node.type === "CallExpression") return rootName(node.callee);
  return undefined;
};

/** `typeof X.Type` or `typeof X.Encoded`. */
const isDerivedFrom = (annotation: ESTree.Node, name: string) => {
  if (annotation.type !== "TSTypeQuery") return false;
  const { exprName } = annotation;
  return (
    exprName.type === "TSQualifiedName" &&
    exprName.left.type === "Identifier" &&
    exprName.left.name === name &&
    (exprName.right.name === "Type" || exprName.right.name === "Encoded")
  );
};

const message = (name: string) =>
  `${name} is an Effect Schema, so its type comes from it: \`type ${name} = typeof ${name}.Type\`. ` +
  "A separate interface or object type can drift from the Schema.";

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require the type of a Schema to be derived from it." },
  },
  create(context) {
    const schemas = new Set<string>();
    const typeDeclarations: Array<ESTree.TSTypeAliasDeclaration | ESTree.TSInterfaceDeclaration> =
      [];
    return {
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier") return;
        if (rootName(node.init) === "Schema") schemas.add(node.id.name);
      },
      TSTypeAliasDeclaration(node) {
        typeDeclarations.push(node);
      },
      TSInterfaceDeclaration(node) {
        typeDeclarations.push(node);
      },
      "Program:exit"() {
        for (const declaration of typeDeclarations) {
          const { name } = declaration.id;
          if (!schemas.has(name)) continue;
          if (
            declaration.type === "TSTypeAliasDeclaration" &&
            isDerivedFrom(declaration.typeAnnotation, name)
          ) {
            continue;
          }
          context.report({ node: declaration.id, message: message(name) });
        }
      },
    };
  },
});
