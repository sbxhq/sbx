import { defineRule, type ESTree } from "@oxlint/plugins";
import * as Schema from "effect/Schema";

const Options = Schema.Struct({
  /** Check only the text of `message` and `reason` properties: a server's errors people read. */
  messagesOnly: Schema.optional(Schema.Boolean),
  /** Copy that waits for a rewrite: a file, relative to the root, and a piece of the text. */
  pending: Schema.optional(
    Schema.Array(Schema.Struct({ file: Schema.String, text: Schema.String })),
  ),
});

/** Two sentences joined by a semicolon: "Building it; sbx connection list shows when". */
const SEMICOLON = /[\p{L}\p{N})'"’`]; +[\p{L}\p{N}`'"]/u;
const COULD_NOT = /\b[Cc]ould not\b/u;

const problemIn = (text: string) => {
  if (SEMICOLON.test(text))
    return "Copy says one thing per sentence: end the first one with a period instead of joining it with a semicolon.";
  if (COULD_NOT.test(text))
    return 'Write "Couldn\'t", as the rest of the copy does, not "Could not".';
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

/** The value of a `message` or `reason` property, as in `new SomeError({ message: "…" })`. */
const isMessage = (node: ESTree.Node) => {
  let parent = node.parent;
  while (
    parent !== null &&
    (parent.type === "TemplateLiteral" || parent.type === "BinaryExpression")
  )
    parent = parent.parent;
  if (parent === null || parent.type !== "Property" || parent.key.type !== "Identifier")
    return false;
  return parent.key.name === "message" || parent.key.name === "reason";
};

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: 'Write copy as plain sentences: no semicolons, no "Could not".' },
    schema: [
      {
        type: "object",
        properties: {
          messagesOnly: { type: "boolean" },
          pending: {
            type: "array",
            items: {
              type: "object",
              properties: { file: { type: "string" }, text: { type: "string" } },
              required: ["file", "text"],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { messagesOnly = false, pending = [] } = Schema.decodeUnknownSync(Options)(
      context.options[0] ?? {},
    );
    const filename = context.filename.split("\\").join("/");
    const isPending = (text: string) =>
      pending.some((entry) => filename.endsWith(`/${entry.file}`) && text.includes(entry.text));
    const check = (node: ESTree.Node, text: string) => {
      if (messagesOnly && !isMessage(node)) return;
      if (isPending(text)) return;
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
        // An interpolation reads as a word: `${name}; ${next}` joins two sentences too.
        check(node, node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join("x"));
      },
      JSXText(node) {
        check(node, node.value);
      },
    };
  },
});
