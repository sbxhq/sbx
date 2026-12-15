import { defineRule, type ESTree } from "@oxlint/plugins";

/** Inside a type argument or a type parameter, where a library's signature asks for `unknown`. */
const isLibraryTypeArgument = (node: ESTree.Node) => {
  let ancestor: ESTree.Node | null = node.parent;
  while (ancestor !== null) {
    if (ancestor.type === "TSTypeParameterInstantiation" || ancestor.type === "TSTypeParameter") {
      return true;
    }
    ancestor = ancestor.parent;
  }
  return false;
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow the unknown type outside a library's type arguments." },
  },
  create(context) {
    return {
      TSUnknownKeyword(node) {
        if (isLibraryTypeArgument(node)) return;
        context.report({
          node,
          message:
            "Don't type a value as unknown. Name the type it has (a service's settings, an SDK's " +
            "error union), decode data from outside with Effect Schema where it comes in, and check " +
            "a shape with Schema.is or Predicate instead of a hand-written type guard.",
        });
      },
    };
  },
});
