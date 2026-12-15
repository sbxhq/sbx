import { defineRule, type ESTree } from "@oxlint/plugins";

const isMember = (node: ESTree.Node, object: string, property?: string): boolean =>
  node.type === "MemberExpression" &&
  node.object.type === "Identifier" &&
  node.object.name === object &&
  node.property.type === "Identifier" &&
  (property === undefined || node.property.name === property);

const endpointName = (node: ESTree.Node): ESTree.Node | undefined => {
  if (node.type !== "CallExpression" || !isMember(node.callee, "HttpApiEndpoint")) return undefined;
  const [name] = node.arguments;
  if (name?.type !== "Literal" || typeof name.value !== "string") return undefined;
  return name;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow two endpoints with the same name in one HttpApiGroup: the later one silently replaces the earlier.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isMember(node.callee, "HttpApiGroup", "make")) return;
        const seen = new Set<string>();
        let call: ESTree.CallExpression = node;
        while (true) {
          const member: ESTree.Node | null = call.parent;
          if (member?.type !== "MemberExpression" || member.object !== call) return;
          const next: ESTree.Node | null = member.parent;
          if (next?.type !== "CallExpression" || next.callee !== member) return;
          call = next;
          if (member.property.type !== "Identifier" || member.property.name !== "add") continue;
          for (const argument of call.arguments) {
            const name = endpointName(argument);
            if (name?.type !== "Literal" || typeof name.value !== "string") continue;
            if (seen.has(name.value)) {
              context.report({
                node: name,
                message: `This group already has an endpoint named "${name.value}"; the later one would replace it.`,
              });
            }
            seen.add(name.value);
          }
        }
      },
    };
  },
});
