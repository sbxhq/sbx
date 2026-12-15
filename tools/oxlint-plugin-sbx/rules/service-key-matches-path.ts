import * as FileSystem from "node:fs";
import * as Path from "node:path";

import * as Schema from "effect/Schema";
import { defineRule, type ESTree } from "@oxlint/plugins";

const decodeManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ name: Schema.optional(Schema.String) })),
);

const packageNames = new Map<string, string | undefined>();

const packageOf = (file: string): { directory: string; name: string } | undefined => {
  let directory = Path.dirname(file);
  while (directory !== Path.dirname(directory)) {
    if (!packageNames.has(directory)) {
      const manifest = Path.join(directory, "package.json");
      packageNames.set(directory, undefined);
      if (FileSystem.existsSync(manifest)) {
        const { name } = decodeManifest(FileSystem.readFileSync(manifest, "utf8"));
        packageNames.set(directory, name);
      }
    }
    const name = packageNames.get(directory);
    if (name !== undefined) return { directory, name };
    directory = Path.dirname(directory);
  }
  return undefined;
};

const expectedKey = (file: string, className: string): string | undefined => {
  const owner = packageOf(file);
  if (owner === undefined) return undefined;
  const folder = Path.relative(owner.directory, Path.dirname(file))
    .split(Path.sep)
    .filter((segment, index) => segment !== "" && !(index === 0 && segment === "src"));
  return [owner.name, ...folder, className].join("/");
};

const isContextService = (callee: ESTree.Node): boolean =>
  callee.type === "CallExpression" &&
  callee.callee.type === "MemberExpression" &&
  callee.callee.object.type === "Identifier" &&
  callee.callee.object.name === "Context" &&
  callee.callee.property.type === "Identifier" &&
  callee.callee.property.name === "Service";

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a Context.Service key to be its package name, folder under src and class name.",
    },
  },
  create(context) {
    return {
      ClassDeclaration(node) {
        const superClass = node.superClass;
        if (superClass?.type !== "CallExpression" || !isContextService(superClass.callee)) return;
        const [key] = superClass.arguments;
        const className = node.id?.name;
        if (className === undefined) return;
        const expected = expectedKey(context.filename, className);
        if (expected === undefined) return;
        if (key?.type === "Literal" && key.value === expected) return;
        context.report({
          node: key ?? superClass,
          message: `Use the service key "${expected}" (package name, folder under src, class name).`,
        });
      },
    };
  },
});
