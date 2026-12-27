import { defineRule, type ESTree } from "@oxlint/plugins";

/** `value._tag` or `value?._tag`. */
const isTagRead = (node: ESTree.Node): boolean => {
  if (node.type === "ChainExpression") return isTagRead(node.expression);
  return (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property.type === "Identifier" &&
    node.property.name === "_tag"
  );
};

const isTagKey = (property: ESTree.ObjectExpression["properties"][number]) =>
  property.type === "Property" &&
  !property.computed &&
  ((property.key.type === "Identifier" && property.key.name === "_tag") ||
    (property.key.type === "Literal" && property.key.value === "_tag"));

const READ_MESSAGE =
  "Don't compare or switch on `_tag` by hand. Use the type's own helpers: `X.$is(\"Case\")` or " +
  "`X.$match` for a Data.TaggedEnum, `X.guards.Case` or `X.match` for a Schema.TaggedUnion, " +
  "`Schema.is(Case)` for a tagged struct, `Match.valueTags` for any other union, `Option.isSome`, " +
  "`Exit.isSuccess`, `Result.isSuccess` and the like for Effect's types, `Effect.catchTag(s)` for " +
  "errors, `instanceof` for an error class, and `Predicate.isTagged` where the type names no tag.";

const LITERAL_MESSAGE =
  "Don't write a `{ _tag: … }` object by hand. Build it with the type's constructor: `X.Case({ … })` " +
  "for a Data.TaggedEnum, `X.cases.Case.make({ … })` for a Schema.TaggedUnion (turn a " +
  "Schema.Union of tagged structs into one), or the tagged struct's `make`.";

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Read and build `_tag` cases with their type's helpers, not by hand." },
  },
  create(context) {
    return {
      BinaryExpression(node) {
        if (!["===", "!==", "==", "!="].includes(node.operator)) return;
        if (!isTagRead(node.left) && !isTagRead(node.right)) return;
        context.report({ node, message: READ_MESSAGE });
      },
      SwitchStatement(node) {
        if (!isTagRead(node.discriminant)) return;
        context.report({ node: node.discriminant, message: READ_MESSAGE });
      },
      ObjectExpression(node) {
        const tagProperty = node.properties.find(isTagKey);
        if (tagProperty === undefined) return;
        context.report({ node: tagProperty, message: LITERAL_MESSAGE });
      },
    };
  },
});
