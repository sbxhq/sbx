import { defineRule, type ESTree } from "@oxlint/plugins";

const nameOf = (node: ESTree.Node) => {
  if (node.type === "Identifier") return node.name;
  if (node.type === "Literal") return String(node.value);
  return undefined;
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Disallow renaming named imports and exports." },
  },
  create(context) {
    return {
      ImportSpecifier(node) {
        const imported = nameOf(node.imported);
        if (imported === node.local.name) return;
        context.report({
          node,
          message:
            `Import ${imported} by its own name. If it clashes with a local name, rename one of ` +
            "them where it is defined, or import the module as a namespace (`import * as X`).",
        });
      },
      ExportSpecifier(node) {
        const local = nameOf(node.local);
        const exported = nameOf(node.exported);
        if (local === exported) return;
        context.report({
          node,
          message: `Export ${local} by its own name; give it the name you want where it is defined.`,
        });
      },
    };
  },
});
