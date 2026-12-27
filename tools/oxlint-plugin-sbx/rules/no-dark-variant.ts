import { defineRule, type ESTree } from "@oxlint/plugins";

import { classesOf, utilityOf, variantsOf } from "../class-strings.ts";

// A logo drawn for each theme swaps by hiding one; that is the only dark: a page needs.
const THEME_SWAPS = new Set(["hidden", "block"]);

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep dark mode in the theme: no dark: classes in the app, except hidden/block for a logo per theme.",
    },
  },
  create(context) {
    const check = (node: ESTree.Node, value: string) => {
      for (const token of classesOf(value)) {
        if (!variantsOf(token).includes("dark")) continue;
        if (THEME_SWAPS.has(utilityOf(token))) continue;
        context.report({
          node,
          message: `"${token}" tunes dark mode by hand. Use a theme color that already differs in .dark (packages/ui/src/styles/globals.css), add one there, or use an @sbx/ui component or variant that carries it.`,
        });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? "");
      },
    };
  },
});
