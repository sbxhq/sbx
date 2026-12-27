import { defineRule, type ESTree } from "@oxlint/plugins";
import { PLAN_LIMITS, PLAN_NAMES, Plans } from "@sbx/contract/billing/fields";
import { IDLE_TIMEOUT_MINUTES } from "@sbx/contract/sandbox/fields";

const plans = Object.entries(Plans).map(([key, plan]) => ({ key, plan, name: PLAN_NAMES[plan] }));

/** Words that make a capitalised plan name the plan: "needs Pro", "then Free", "the Team plan". */
const planContext = (name: string) =>
  new RegExp(`\\b(?:on|to|needs?|then|in|from|than|of|with) ${name}\\b|\\b${name} plan\\b`, "u");

const wholeWord = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, "u");

const planNameIn = (text: string) => {
  const named = plans.filter(({ name }) => wholeWord(name).test(text));
  if (named.length >= 2) return named[0];
  return named.find(({ name }) => text.trim() === name || planContext(name).test(text));
};

/** How a limit is said in copy; a limit of 1 reads like any singular, so only larger ones count. */
const LIMIT_UNITS = [
  ["runningSandboxes", "(?:running )?sandboxes"],
  ["repositories", "repositories"],
  ["members", "(?:members|seats|people)"],
] as const;

const limits = plans.flatMap(({ key, plan }) =>
  LIMIT_UNITS.flatMap(([limit, unit]) => {
    const value = PLAN_LIMITS[plan][limit];
    if (value === null || value < 2) return [];
    return [{ key, limit, pattern: new RegExp(`\\b${value} ${unit}\\b`, "u") }];
  }),
);

const boundsIn = (text: string) =>
  wholeWord(String(IDLE_TIMEOUT_MINUTES.minimum)).test(text) &&
  wholeWord(String(IDLE_TIMEOUT_MINUTES.maximum)).test(text);

const problemIn = (text: string) => {
  const plan = planNameIn(text);
  if (plan !== undefined)
    return `"${plan.name}" is a plan's name: interpolate PLAN_NAMES[Plans.${plan.key}] from @sbx/contract/billing/fields, so copy follows a renamed plan.`;
  const limit = limits.find(({ pattern }) => pattern.test(text));
  if (limit !== undefined)
    return `That number is a plan's limit: interpolate PLAN_LIMITS[Plans.${limit.key}].${limit.limit} from @sbx/contract/billing/fields, so copy says what billing enforces.`;
  if (boundsIn(text))
    return "Those numbers are the idle timeout's bounds: interpolate IDLE_TIMEOUT_MINUTES.minimum and .maximum from @sbx/contract/sandbox/fields, so copy says what the API accepts.";
  return undefined;
};

/** A string that is code, not text: a module path, a key, a literal type. */
const isCode = (node: ESTree.Node) => {
  const parent = node.parent;
  if (parent === null) return false;
  if (parent.type === "ImportDeclaration" || parent.type === "ExportNamedDeclaration") return true;
  if (parent.type === "ExportAllDeclaration" || parent.type === "TSLiteralType") return true;
  if (parent.type === "ImportExpression") return true;
  return parent.type === "Property" && parent.key === node && !parent.computed;
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Take plan names, plan limits and the contract's bounds in copy from the contract.",
    },
  },
  create(context) {
    const check = (node: ESTree.Node, text: string) => {
      const message = problemIn(text);
      if (message !== undefined) context.report({ node, message });
    };
    return {
      Literal(node) {
        if (typeof node.value !== "string" || isCode(node)) return;
        check(node, node.value);
      },
      TemplateLiteral(node) {
        if (node.parent?.type === "TaggedTemplateExpression") return;
        check(node, node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(" … "));
      },
      JSXText(node) {
        check(node, node.value);
      },
    };
  },
});
