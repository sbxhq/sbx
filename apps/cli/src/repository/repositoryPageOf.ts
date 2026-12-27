import type { RepositoryDetails } from "@sbx/contract";

/** The repository's page in the web app. */
export const repositoryPageOf = (repositoryDetails: RepositoryDetails, appUrl: URL) =>
  new URL(`/repositories/${repositoryDetails.id}`, appUrl);
