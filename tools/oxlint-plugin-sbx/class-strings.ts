import type { ESTree } from "@oxlint/plugins";

export type ClassString = {
  readonly node: ESTree.Node;
  readonly value: string;
};

/**
 * The string pieces a className expression can end up as: literals, template parts, and the
 * arguments of `cn(…)`, through conditionals, `&&` and arrays.
 */
export const classStringsOf = (
  expression: ESTree.Expression | ESTree.JSXEmptyExpression | ESTree.SpreadElement | null,
): ReadonlyArray<ClassString> => {
  if (expression === null) return [];
  switch (expression.type) {
    case "Literal":
      if (typeof expression.value !== "string") return [];
      return [{ node: expression, value: expression.value }];
    case "TemplateLiteral":
      return [
        ...expression.quasis.map((quasi) => ({ node: quasi, value: quasi.value.cooked ?? "" })),
        ...expression.expressions.flatMap(classStringsOf),
      ];
    case "CallExpression":
      return expression.arguments.flatMap(classStringsOf);
    case "ConditionalExpression":
      return [...classStringsOf(expression.consequent), ...classStringsOf(expression.alternate)];
    case "LogicalExpression":
      return [...classStringsOf(expression.left), ...classStringsOf(expression.right)];
    case "ArrayExpression":
      return expression.elements.flatMap((element) => classStringsOf(element));
    case "SpreadElement":
      return classStringsOf(expression.argument);
    default:
      return [];
  }
};

/** Where a class's variants end: after its last colon outside brackets. */
const utilityStart = (token: string) => {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < token.length; index += 1) {
    const character = token[index];
    if (character === "[" || character === "(") depth += 1;
    if (character === "]" || character === ")") depth -= 1;
    if (character === ":" && depth === 0) start = index + 1;
  }
  return start;
};

/** A class's utility without its variants (`hover:`, `dark:`, `data-[x]:`) and its `!`. */
export const utilityOf = (token: string) => token.slice(utilityStart(token)).replace(/^!|!$/gu, "");

/** A class's variants, each without its colon. */
export const variantsOf = (token: string) =>
  token
    .slice(0, utilityStart(token))
    .split(":")
    .filter((variant) => variant !== "");

export const classesOf = (value: string) => value.split(/\s+/u).filter((token) => token !== "");
