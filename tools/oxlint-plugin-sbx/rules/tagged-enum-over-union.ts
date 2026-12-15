import { defineRule, type ESTree } from "@oxlint/plugins";

/** An object type whose `_tag` is written as a string literal, like `{ readonly _tag: "Ready" }`. */
const isLiteralTaggedObjectType = (member: ESTree.TSType) =>
  member.type === "TSTypeLiteral" &&
  member.members.some(
    (property) =>
      property.type === "TSPropertySignature" &&
      property.key.type === "Identifier" &&
      property.key.name === "_tag" &&
      property.typeAnnotation?.typeAnnotation.type === "TSLiteralType",
  );

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Write a union of `_tag` cases as Data.TaggedEnum." },
  },
  create(context) {
    return {
      TSUnionType(node) {
        if (node.types.length < 2 || !node.types.every(isLiteralTaggedObjectType)) return;
        context.report({
          node,
          message:
            "Write a union of `_tag` cases as Effect's Data.TaggedEnum: `type X = Data.TaggedEnum<{ " +
            "A: {}; B: { readonly field: string } }>` and `const X = Data.taggedEnum<X>()`, then build " +
            "cases with `X.A()` and read them with `X.$match` or `X.$is`. A union that crosses a " +
            "boundary is a Schema instead.",
        });
      },
    };
  },
});
