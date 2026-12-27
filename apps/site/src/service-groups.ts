import { ServiceRecipes, Services, type ServiceKind } from "@sbx/contract/service/fields";

// Every service sbx can branch, grouped by the kind the contract gives it. A kind fails the
// typecheck here until it has a label; the labels' order is the groups' order.
const kindLabels: Record<ServiceKind, string> = {
  database: "Databases",
  cache: "Cache",
  storage: "Storage",
  search: "Search",
  secrets: "Secrets",
  ai: "AI",
  analytics: "Analytics",
};

// The contract names services by their keys; these read differently on the page.
const displayNames: Partial<Record<string, string>> = {
  r2: "Cloudflare R2",
  d1: "Cloudflare D1",
  turbopuffer: "turbopuffer",
};

// Tinybird is an analytics database, and on its own it would leave Analytics a block of one.
const shelvedAs: Partial<Record<string, ServiceKind>> = { tinybird: "database" };

const allServices = Object.entries(Services).map(([name, id]) => ({
  name: displayNames[id] ?? name,
  id,
  kind: shelvedAs[id] ?? ServiceRecipes[id].kind,
}));

const groupsByKind = Object.entries(kindLabels).map(([kind, label]) => ({
  label,
  services: allServices.filter((service) => service.kind === kind),
}));

// A kind with one service would be a near-empty block, so those share one block at the end,
// named in sentence case: "Cache, storage and AI".
const loneGroups = groupsByKind.filter((group) => group.services.length === 1);
const inSentence = (label: string, index: number) => {
  if (index === 0 || label === "AI") return label;
  return label.toLowerCase();
};
const loneLabels = loneGroups.map((group, index) => inSentence(group.label, index));
export const serviceGroups = [
  ...groupsByKind.filter((group) => group.services.length > 1),
  {
    label: [loneLabels.slice(0, -1).join(", "), loneLabels.at(-1)].filter(Boolean).join(" and "),
    services: loneGroups.flatMap((group) => group.services),
  },
].filter((group) => group.services.length > 0);
