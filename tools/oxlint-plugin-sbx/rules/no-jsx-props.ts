import { defineRule, type ESTree } from "@oxlint/plugins";

// The props libraries take an element in by design: Base UI's `render` (what a part renders as)
// and Suspense's `fallback`.
const LIBRARY_SLOTS = new Set(["children", "render", "fallback"]);

// Types that hold markup or a component.
const MARKUP_TYPES = new Set([
  "ReactNode",
  "ReactElement",
  "Element",
  "ComponentType",
  "FC",
  "FunctionComponent",
  "ElementType",
  "LucideIcon",
]);

const COMPONENT_REFERENCE = /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)*$/u;

const MESSAGE =
  "Don't pass markup or a component as a prop other than children. Compose instead: let the " +
  "component take children, give it parts to nest (`<PageTitleBar><PageTitle … /><PageActions>…" +
  "</PageActions></PageTitleBar>`), or write the markup in the feature component.";

type Expression = ESTree.Expression;

const holdsMarkup = (expression: Expression): boolean => {
  switch (expression.type) {
    case "JSXElement":
    case "JSXFragment":
      return true;
    case "LogicalExpression":
      return holdsMarkup(expression.left) || holdsMarkup(expression.right);
    case "ConditionalExpression":
      return holdsMarkup(expression.consequent) || holdsMarkup(expression.alternate);
    case "ParenthesizedExpression":
      return holdsMarkup(expression.expression);
    case "ArrowFunctionExpression":
      // A render prop, `renderItem={(item) => <Row … />}`.
      return expression.body.type !== "BlockStatement" && holdsMarkup(expression.body);
    case "Identifier":
      // A component handed over by reference, `icon={MailIcon}`.
      return COMPONENT_REFERENCE.test(expression.name) && expression.name !== "Infinity";
    default:
      return false;
  }
};

const typeNameOf = (typeName: ESTree.TSTypeName): string | undefined => {
  if (typeName.type === "Identifier") return typeName.name;
  if (typeName.type === "TSQualifiedName") return typeName.right.name;
  return undefined;
};

const typeHoldsMarkup = (type: ESTree.TSType): boolean => {
  if (type.type === "TSUnionType") return type.types.some(typeHoldsMarkup);
  if (type.type !== "TSTypeReference") return false;
  return MARKUP_TYPES.has(typeNameOf(type.typeName) ?? "");
};

const COMPONENT_NAME = /^[A-Z]/u;

const isComponent = (node: ESTree.Node | null) => {
  if (node?.type === "FunctionDeclaration") return COMPONENT_NAME.test(node.id?.name ?? "");
  if (node?.type !== "ArrowFunctionExpression" && node?.type !== "FunctionExpression") return false;
  const declarator = node.parent;
  return (
    declarator.type === "VariableDeclarator" &&
    declarator.id.type === "Identifier" &&
    COMPONENT_NAME.test(declarator.id.name)
  );
};

// A component's props: the type of its first parameter, or a type named `…Props`. A markup type
// elsewhere (a list of the sidebar's entries and their icons) is data, not a prop.
const isPropsType = (member: ESTree.TSPropertySignature) => {
  const container = member.parent;
  if (container.type === "TSInterfaceBody") {
    return (
      container.parent.type === "TSInterfaceDeclaration" &&
      container.parent.id.name.endsWith("Props")
    );
  }
  if (container.type !== "TSTypeLiteral") return false;
  const holder = container.parent;
  if (holder.type === "TSTypeAliasDeclaration") return holder.id.name.endsWith("Props");
  if (holder.type !== "TSTypeAnnotation") return false;
  const parameter = holder.parent;
  if (parameter.type !== "Identifier") return false;
  const owner = parameter.parent;
  return isComponent(owner) && "params" in owner && owner.params[0] === parameter;
};

const keyName = (key: ESTree.PropertyKey) => {
  if (key.type === "Identifier") return key.name;
  if (key.type === "Literal") return String(key.value);
  return undefined;
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow passing JSX or components as props other than children; compose with children instead.",
    },
  },
  create(context) {
    return {
      JSXAttribute(attribute) {
        if (attribute.name.type !== "JSXIdentifier") return;
        if (LIBRARY_SLOTS.has(attribute.name.name)) return;
        const value = attribute.value;
        if (value === null) return;
        if (value.type === "JSXElement" || value.type === "JSXFragment") {
          context.report({ node: attribute, message: MESSAGE });
          return;
        }
        if (value.type !== "JSXExpressionContainer") return;
        if (value.expression.type === "JSXEmptyExpression") return;
        if (!holdsMarkup(value.expression)) return;
        context.report({ node: attribute, message: MESSAGE });
      },
      TSPropertySignature(member) {
        if (member.typeAnnotation === null) return;
        if (LIBRARY_SLOTS.has(keyName(member.key) ?? "")) return;
        if (!isPropsType(member)) return;
        if (!typeHoldsMarkup(member.typeAnnotation.typeAnnotation)) return;
        context.report({ node: member, message: MESSAGE });
      },
    };
  },
});
