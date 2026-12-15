import * as Path from "node:path";

import { defineRule } from "@oxlint/plugins";

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const ALLOWED_ROOTS = new Set(["tools", "e2e"]);

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Allow test files only under tools/ and e2e/." },
  },
  create(context) {
    return {
      Program(node) {
        if (!TEST_FILE.test(context.filename)) return;
        const root = Path.relative(context.cwd, context.filename).split(Path.sep)[0] ?? "";
        if (ALLOWED_ROOTS.has(root)) return;
        context.report({
          node,
          message:
            "No unit or frontend tests. Make the wrong state unrepresentable, add a lint rule, " +
            "model it, or prove it end to end under e2e/.",
        });
      },
    };
  },
});
