import { defineRule } from "@oxlint/plugins";

/** How a statement starts, as opposed to a fragment (`lower(…)`, `now()`, `${column} + 1`). */
const STATEMENT =
  /^\s*(?:select|insert|update|delete|with|lock|begin|commit|rollback|savepoint|set|reset|create|drop|alter|truncate|do|call|vacuum|analyze|explain|notify|listen|copy|grant|revoke|refresh)\b/iu;

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow SQL statements written as tagged templates; queries are Drizzle's builders, and `sql` only fills in a fragment.",
    },
  },
  create(context) {
    return {
      TaggedTemplateExpression(node) {
        const [head] = node.quasi.quasis;
        if (head === undefined || !STATEMENT.test(head.value.raw)) return;
        context.report({
          node,
          message:
            'Write the query with Drizzle\'s builders (`database.select()…`, `.update()`, `.for("update")` to lock a row ' +
            "that stands for what is serialized); a `sql` template only fills in a fragment of one. " +
            "Where Drizzle can't say it (an advisory lock, `for update skip locked` in a CTE), keep it with a suppression that says why.",
        });
      },
    };
  },
});
