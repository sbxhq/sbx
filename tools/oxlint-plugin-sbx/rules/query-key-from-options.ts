import { defineRule, type ESTree } from "@oxlint/plugins";

const DEFINES_KEY = new Set(["queryOptions", "infiniteQueryOptions"]);

// QueryClient's methods that take a key as their first argument rather than in a filter object.
const TAKES_KEY_FIRST = new Set(["getQueryData", "setQueryData", "getQueryState"]);

const MESSAGE =
  "Write a query key only in its queryOptions(...). Elsewhere take it from there, " +
  "`<name>Query(...).queryKey`, so a renamed key can't miss a caller; a prefix is the shorter " +
  "query's key (`repositoriesQuery.queryKey` covers every repository query unless `exact: true`).";

const calleeName = (call: ESTree.CallExpression) => {
  if (call.callee.type === "Identifier") return call.callee.name;
  if (call.callee.type === "MemberExpression" && call.callee.property.type === "Identifier") {
    return call.callee.property.name;
  }
  return undefined;
};

// `[...templateQuery(id).queryKey, "log"]` still starts from the query's own key.
const extendsAKey = (array: ESTree.ArrayExpression) => {
  const [first] = array.elements;
  return (
    first?.type === "SpreadElement" &&
    first.argument.type === "MemberExpression" &&
    first.argument.property.type === "Identifier" &&
    first.argument.property.name === "queryKey"
  );
};

const isPropertyNamedQueryKey = (property: ESTree.ObjectProperty) =>
  (property.key.type === "Identifier" && property.key.name === "queryKey") ||
  (property.key.type === "Literal" && property.key.value === "queryKey");

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Allow array literal query keys only inside queryOptions(...); everywhere else use the query's own `.queryKey`.",
    },
  },
  create(context) {
    return {
      ObjectExpression(object) {
        const call = object.parent;
        if (
          call.type === "CallExpression" &&
          call.arguments[0] === object &&
          DEFINES_KEY.has(calleeName(call) ?? "")
        ) {
          return;
        }
        for (const property of object.properties) {
          if (property.type !== "Property" || !isPropertyNamedQueryKey(property)) continue;
          if (property.value.type !== "ArrayExpression" || extendsAKey(property.value)) continue;
          context.report({ node: property.value, message: MESSAGE });
        }
      },
      CallExpression(call) {
        if (!TAKES_KEY_FIRST.has(calleeName(call) ?? "")) return;
        const [key] = call.arguments;
        if (key?.type !== "ArrayExpression" || extendsAKey(key)) return;
        context.report({ node: key, message: MESSAGE });
      },
    };
  },
});
