import { defineRule } from "@oxlint/plugins";

const VERB_AND_NOUN = /^[a-z]+[A-Z][A-Za-z0-9]*$/u;

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Name a useMutation result after what it does: a verb and a noun." },
  },
  create(context) {
    return {
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier") return;
        const init = node.init;
        if (init?.type !== "CallExpression") return;
        if (init.callee.type !== "Identifier" || init.callee.name !== "useMutation") return;
        if (VERB_AND_NOUN.test(node.id.name)) return;
        context.report({
          node: node.id,
          message: `Name the mutation with a verb and what it acts on, e.g. acceptInvitation or removeMember, not "${node.id.name}".`,
        });
      },
    };
  },
});
