import { defineRule, type ESTree } from "@oxlint/plugins";

const RAW_LINE =
  "Show an error with FieldError (@sbx/ui/components/field), or a toast, not a hand-written " +
  "line: FieldError has the error's look and role, and shows only when there is a message.";

const RESERVED_LINE =
  "Don't reserve a line for FieldError with min-h-*: it shows only with a message, so the form " +
  "moves only in answer to the person.";

const attributeNamed = (element: ESTree.JSXOpeningElement, name: string) =>
  element.attributes.find(
    (attribute): attribute is ESTree.JSXAttribute =>
      attribute.type === "JSXAttribute" &&
      attribute.name.type === "JSXIdentifier" &&
      attribute.name.name === name,
  );

const stringValue = (attribute: ESTree.JSXAttribute | undefined) => {
  const value = attribute?.value;
  if (value?.type === "Literal" && typeof value.value === "string") return value.value;
  if (value?.type === "JSXExpressionContainer" && value.expression.type === "TemplateLiteral") {
    return value.expression.quasis.map((quasi) => quasi.value.raw).join(" ");
  }
  return undefined;
};

const classesOf = (element: ESTree.JSXOpeningElement) =>
  (stringValue(attributeNamed(element, "className")) ?? "").split(/\s+/u);

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Show errors with the shared FieldError, not a hand-written alert line, and reserve no line for it.",
    },
  },
  create(context) {
    return {
      JSXOpeningElement(element) {
        if (element.name.type !== "JSXIdentifier") return;
        const { name } = element.name;
        if (name === "FieldError") {
          if (classesOf(element).some((each) => each.startsWith("min-h-"))) {
            context.report({ node: element, message: RESERVED_LINE });
          }
          return;
        }
        // Only the page's own elements: a component (an icon in the error's colour) is not a line.
        if (!/^[a-z]/u.test(name)) return;
        const alert = stringValue(attributeNamed(element, "role")) === "alert";
        if (alert || classesOf(element).includes("text-destructive")) {
          context.report({ node: element, message: RAW_LINE });
        }
      },
    };
  },
});
