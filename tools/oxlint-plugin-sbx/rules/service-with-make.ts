import { defineRule, type ESTree } from "@oxlint/plugins";

const isContextService = (callee: ESTree.Node): boolean =>
  callee.type === "CallExpression" &&
  callee.callee.type === "MemberExpression" &&
  callee.callee.object.type === "Identifier" &&
  callee.callee.object.name === "Context" &&
  callee.callee.property.type === "Identifier" &&
  callee.callee.property.name === "Service";

const hasMake = (options: ESTree.Node | undefined) =>
  options?.type === "ObjectExpression" &&
  options.properties.some(
    (property) =>
      property.type === "Property" &&
      property.key.type === "Identifier" &&
      property.key.name === "make",
  );

/**
 * A service that sbx implements (its class declares a layer) is built from `make`, so its
 * shape is inferred from what `make` returns. A service only provided from outside, like
 * `CurrentUser`, has no layer and no `make`.
 */
export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Build a Context.Service from make." },
  },
  create(context) {
    return {
      ClassDeclaration(node) {
        const superClass = node.superClass;
        if (superClass?.type !== "CallExpression" || !isContextService(superClass.callee)) return;
        const declaresLayer = node.body.body.some(
          (member) => member.type === "PropertyDefinition" && member.static,
        );
        if (!declaresLayer || hasMake(superClass.arguments[1])) return;
        context.report({
          node: superClass,
          message:
            "Build the service from make: `Context.Service<X>()(key, { make: Effect.gen(…) })` " +
            "and `Layer.effect(this, this.make)`, so its shape is inferred from what make returns.",
        });
      },
    };
  },
});
