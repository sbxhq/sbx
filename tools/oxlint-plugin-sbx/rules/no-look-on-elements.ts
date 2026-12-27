import { defineRule, type ESTree } from "@oxlint/plugins";

import { classStringsOf, classesOf, utilityOf } from "../class-strings.ts";

/** What a class changes about how a thing looks, by its utility; null for layout and plain color. */
const lookOf = (utility: string) => {
  if (/^text-(xs|sm|base|lg|\d?xl)$/u.test(utility)) return "text size";
  if (/^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/u.test(utility))
    return "font weight";
  if (utility.startsWith("tracking-")) return "letter spacing";
  if (/^rounded(-|$)/u.test(utility)) return "corner radius";
  if (/^ring(-|$)/u.test(utility) && !utility.startsWith("ring-offset-")) return "ring";
  if (/^shadow(-|$)/u.test(utility)) return "shadow";
  if (/^(bg|border)-.+\/(\d+|\[.+\]|\(.+\))$/u.test(utility)) return "tint";
  return null;
};

/** The typography a component's no-restyle refuses, which the inner-element trick moves inside it. */
const typographyOf = (utility: string) => {
  if (/^font-(mono|sans|serif|heading)$/u.test(utility)) return "font";
  return null;
};

const nameOf = (name: ESTree.JSXElementName) => {
  if (name.type === "JSXIdentifier") return name.name;
  if (name.type === "JSXMemberExpression") return nameOf(name.object);
  return "";
};

const isElement = (name: string) => /^[a-z]/u.test(name);

/** The children that aren't whitespace between tags. */
const contentOf = (element: ESTree.JSXElement) =>
  element.children.filter((child) => child.type !== "JSXText" || child.value.trim() !== "");

const classStringsOfAttribute = (value: ESTree.JSXAttribute["value"]) => {
  if (value === null) return [];
  if (value.type === "JSXExpressionContainer") return classStringsOf(value.expression);
  if (value.type === "Literal") return classStringsOf(value);
  return [];
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Look classes (text size, weight, tracking, radius, ring, shadow, tints) come from @sbx/ui components, not from plain elements.",
    },
  },
  create(context) {
    const uiComponents = new Set<string>();
    return {
      ImportDeclaration(declaration) {
        if (!declaration.source.value.startsWith("@sbx/ui/components/")) return;
        for (const specifier of declaration.specifiers) uiComponents.add(specifier.local.name);
      },
      JSXElement(element) {
        const name = nameOf(element.openingElement.name);
        if (!isElement(name)) return;
        const className = element.openingElement.attributes.find(
          (attribute): attribute is ESTree.JSXAttribute =>
            attribute.type === "JSXAttribute" &&
            attribute.name.type === "JSXIdentifier" &&
            attribute.name.name === "className",
        );
        if (className === undefined) return;
        const strings = classStringsOfAttribute(className.value);
        // An element that is all a component holds, carrying what the component's own
        // className may not: the component's look moved one level in.
        const parent = element.parent;
        let wrapped: string | null = null;
        if (
          parent.type === "JSXElement" &&
          uiComponents.has(nameOf(parent.openingElement.name)) &&
          contentOf(parent).length === 1
        ) {
          wrapped = nameOf(parent.openingElement.name);
        }
        for (const { node, value } of strings) {
          for (const token of classesOf(value)) {
            const utility = utilityOf(token);
            const look = lookOf(utility);
            if (look !== null) {
              context.report({
                node,
                message: `"${token}" sets the ${look} of a <${name}>. Use an @sbx/ui component or one of its variants (add one in packages/ui if none fits); a page lays out, it doesn't style.`,
              });
              continue;
            }
            if (wrapped !== null && typographyOf(utility) !== null) {
              context.report({
                node,
                message: `"${token}" on the <${name}> that fills <${wrapped}> restyles <${wrapped}> from inside. Use a variant of <${wrapped}>, or add one in packages/ui.`,
              });
            }
          }
        }
      },
    };
  },
});
