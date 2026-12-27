import { defineRule, type ESTree } from "@oxlint/plugins";

/** A type argument's generic or a type parameter: the nearest one `unknown` sits in. */
const enclosingTypeArguments = (node: ESTree.Node) => {
  let ancestor: ESTree.Node | null = node.parent;
  while (ancestor !== null) {
    if (ancestor.type === "TSTypeParameterInstantiation" || ancestor.type === "TSTypeParameter") {
      return ancestor;
    }
    ancestor = ancestor.parent;
  }
  return null;
};

/** The name a generic is reached by: `Schedule` in `Schedule.Schedule<…>`, `Foo` in `foo<…>()`. */
const rootName = (node: ESTree.Node | null | undefined): string | null => {
  if (node === null || node === undefined) return null;
  if (node.type === "Identifier") return node.name;
  if (node.type === "TSQualifiedName") return rootName(node.left);
  if (node.type === "MemberExpression") return rootName(node.object);
  return null;
};

const genericNameOf = (typeArguments: ESTree.TSTypeParameterInstantiation) => {
  const generic = typeArguments.parent;
  if (generic.type === "TSTypeReference") return rootName(generic.typeName);
  if (generic.type === "CallExpression" || generic.type === "NewExpression") {
    return rootName(generic.callee);
  }
  if (generic.type === "TSClassImplements" || generic.type === "TSInterfaceHeritage") {
    return rootName(generic.expression);
  }
  return null;
};

const isOwnModule = (source: string) => source.startsWith(".") || source.startsWith("@sbx/");

const UNKNOWN_MESSAGE =
  "Don't type a value as unknown. Name the type it has (a service's settings, an SDK's " +
  "error union), decode data from outside with Effect Schema where it comes in, and check " +
  "a shape with Schema.is or Predicate instead of a hand-written type guard.";

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow the unknown type and Schema.Unknown outside a library's type arguments.",
    },
  },
  create(context) {
    const importSources = new Map<string, string>();
    const declaredNames = new Set<string>();
    const typeArgumentsOfGenerics: Array<{ readonly node: ESTree.Node; readonly name: string }> =
      [];
    /** Declared in this file or imported from one of ours; a global or a library's otherwise. */
    const isOwnGeneric = (name: string) => {
      const source = importSources.get(name);
      if (source === undefined) return declaredNames.has(name);
      return isOwnModule(source);
    };
    const declare = (id: ESTree.Node | null | undefined) => {
      if (id?.type === "Identifier") declaredNames.add(id.name);
    };
    return {
      ImportDeclaration(node) {
        for (const specifier of node.specifiers) {
          importSources.set(specifier.local.name, node.source.value);
        }
      },
      TSTypeAliasDeclaration: (node) => declare(node.id),
      TSInterfaceDeclaration: (node) => declare(node.id),
      ClassDeclaration: (node) => declare(node.id),
      FunctionDeclaration: (node) => declare(node.id),
      VariableDeclarator: (node) => declare(node.id),
      TSUnknownKeyword(node) {
        const typeArguments = enclosingTypeArguments(node);
        if (typeArguments === null) {
          context.report({ node, message: UNKNOWN_MESSAGE });
          return;
        }
        if (typeArguments.type !== "TSTypeParameterInstantiation") return;
        const name = genericNameOf(typeArguments);
        if (name !== null) typeArgumentsOfGenerics.push({ node, name });
      },
      MemberExpression(node) {
        if (node.computed || node.object.type !== "Identifier" || node.object.name !== "Schema")
          return;
        if (node.property.type !== "Identifier" || node.property.name !== "Unknown") return;
        context.report({
          node,
          message:
            "Don't decode a value as Schema.Unknown. Decode it with the Schema of what it is (a " +
            "service's declared options, the answer's fields you read), so the type flows from there.",
        });
      },
      "Program:exit"() {
        for (const { node, name } of typeArgumentsOfGenerics) {
          if (!isOwnGeneric(name)) continue;
          context.report({
            node,
            message:
              `Don't pass unknown to ${name}, a generic of our own: name the type it holds. ` +
              "unknown stays only where a library's signature asks for it.",
          });
        }
      },
    };
  },
});
