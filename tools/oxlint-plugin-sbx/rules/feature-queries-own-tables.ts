import * as Path from "node:path";

import { defineRule, type ESTree } from "@oxlint/plugins";

const SERVER_FEATURE = /[\\/]apps[\\/]server[\\/]src[\\/]([^\\/]+)[\\/]/u;
const QUERIES = new Set(["from", "update", "insert", "delete"]);
const SCHEMA_FILES = new Set(["schema.ts", "schema"]);
// database/schema.ts re-exports every feature's tables, so it names no owner.
const ALL_TABLES = "database";

const featureOf = (path: string) => SERVER_FEATURE.exec(path)?.[1];

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "In apps/server, a feature queries only its own tables; it reaches another feature's through that feature's service.",
    },
  },
  create(context) {
    const feature = featureOf(context.filename);
    if (
      feature === undefined ||
      feature === ALL_TABLES ||
      SCHEMA_FILES.has(Path.basename(context.filename))
    ) {
      return {};
    }
    const tables = new Map<string, string>();
    const namespaces = new Map<string, string>();

    const ownerOf = (table: ESTree.Node) => {
      if (table.type === "Identifier") return tables.get(table.name);
      if (table.type !== "MemberExpression" || table.object.type !== "Identifier") return undefined;
      return namespaces.get(table.object.name);
    };

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (node.importKind === "type" || !source.startsWith(".")) return;
        if (!SCHEMA_FILES.has(Path.basename(source))) return;
        const owner = featureOf(Path.resolve(Path.dirname(context.filename), source));
        if (owner === undefined || owner === feature) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier") {
            namespaces.set(specifier.local.name, owner);
            continue;
          }
          if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type") {
            tables.set(specifier.local.name, owner);
          }
        }
      },
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "MemberExpression" || callee.property.type !== "Identifier") return;
        const query = callee.property.name;
        const [table] = node.arguments;
        if (!QUERIES.has(query) || table === undefined) return;
        const owner = ownerOf(table);
        if (owner === undefined) return;
        const tableName = context.sourceCode.getText(table);
        if (owner === ALL_TABLES) {
          context.report({
            node: table,
            message: `Import ${tableName} from the schema.ts of the feature that owns it, not from database/schema.ts.`,
          });
          return;
        }
        context.report({
          node: table,
          message:
            `${tableName} belongs to the ${owner} feature: ${feature}/ may join it but not .${query}(…) it. ` +
            `Call a service in ${owner}/ (its store or service class), adding a named method there for this query.`,
        });
      },
    };
  },
});
