import { defineRule, type ESTree } from "@oxlint/plugins";

/** `RepositoryNotFound` in `new RepositoryNotFound(…)`, `FooError` in `new errors.FooError(…)`. */
const classNameOf = (callee: ESTree.Node) => {
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression" && callee.property.type === "Identifier") {
    return callee.property.name;
  }
  return null;
};

/** Where `RepositoryNotFound` and the like come from: the contract, or a feature's errors.ts. */
const isErrorModule = (source: string) =>
  source === "@sbx/contract" ||
  source.startsWith("@sbx/contract/") ||
  /(?:^|\/)errors(?:\.ts)?$/u.test(source);

/** `Schema.TaggedError<…>()(…)`, `Data.TaggedError(…)`, `Schema.ErrorClass…`, `Error`. */
const isErrorSuperClass = (node: ESTree.Node | null): boolean => {
  if (node === null) return false;
  if (node.type === "Identifier") return node.name.endsWith("Error");
  if (node.type === "MemberExpression") {
    return (
      (node.property.type === "Identifier" &&
        (node.property.name.endsWith("Error") || node.property.name === "ErrorClass")) ||
      isErrorSuperClass(node.object)
    );
  }
  if (node.type === "CallExpression") return isErrorSuperClass(node.callee);
  if (node.type === "TSInstantiationExpression") return isErrorSuperClass(node.expression);
  return false;
};

const isInsideFunction = (node: ESTree.Node) => {
  let ancestor: ESTree.Node | null = node.parent;
  while (ancestor !== null) {
    if (
      ancestor.type === "FunctionDeclaration" ||
      ancestor.type === "FunctionExpression" ||
      ancestor.type === "ArrowFunctionExpression"
    ) {
      return true;
    }
    ancestor = ancestor.parent;
  }
  return false;
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Build an error where it fails, not once at the top of a module." },
  },
  create(context) {
    const errorModuleImports = new Set<string>();
    const errorClasses = new Set<string>();
    const builtAtModuleLevel: Array<{ readonly node: ESTree.Node; readonly name: string }> = [];
    return {
      ImportDeclaration(node) {
        if (!isErrorModule(node.source.value)) return;
        for (const specifier of node.specifiers) errorModuleImports.add(specifier.local.name);
      },
      ClassDeclaration(node) {
        if (node.id !== null && isErrorSuperClass(node.superClass)) errorClasses.add(node.id.name);
      },
      NewExpression(node) {
        // A script's top-level `throw new Error(…)` builds it where it fails.
        if (node.parent.type === "ThrowStatement" || isInsideFunction(node)) return;
        const name = classNameOf(node.callee);
        if (name !== null) builtAtModuleLevel.push({ node, name });
      },
      "Program:exit"() {
        for (const { node, name } of builtAtModuleLevel) {
          const isError =
            name.endsWith("Error") || errorModuleImports.has(name) || errorClasses.has(name);
          if (!isError) continue;
          context.report({
            node,
            message:
              `Build ${name} where the code fails (\`return yield* new ${name}({ … })\`), not ` +
              "once at the top of the module: the error then carries the failure's own trace. " +
              "A message shared by several places can stay a string constant.",
          });
        }
      },
    };
  },
});
