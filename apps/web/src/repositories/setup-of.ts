import type { RepositoryDetails } from "@sbx/contract";

/** Whether a repository is ready for sandboxes, as its next missing step or where it runs. */
export const setupOf = (repositoryDetails: RepositoryDetails, providerName: string | undefined) => {
  if (repositoryDetails.recipeSavedAt === null) return "Not set up yet";
  if (providerName === undefined) return "Pick where it runs";
  return `${providerName} · ${repositoryDetails.defaultBranch}`;
};
