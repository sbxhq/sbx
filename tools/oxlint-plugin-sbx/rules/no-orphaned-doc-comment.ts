import { defineRule } from "@oxlint/plugins";

const isDocComment = (comment: { readonly type: string; readonly value: string }) =>
  comment.type === "Block" && comment.value.startsWith("*");

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Report a doc comment directly followed by another, which leaves the first one on nothing.",
    },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Program() {
        const comments = sourceCode.getAllComments();
        for (const [index, comment] of comments.entries()) {
          const next = comments[index + 1];
          if (next === undefined || !isDocComment(comment) || !isDocComment(next)) continue;
          if (sourceCode.text.slice(comment.range[1], next.range[0]).trim() !== "") continue;
          context.report({
            loc: comment.loc,
            message:
              "This doc comment documents nothing: the next one sits on the declaration below. Move " +
              "it onto the declaration it describes, or merge the two.",
          });
        }
      },
    };
  },
});
