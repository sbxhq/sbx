import type { RepositoryDetails } from "@sbx/contract";

/** The repository's page in the web app, under its organization's pages (`SbxClient.organizationUrl`). */
export const repositoryPageOf = (repositoryDetails: RepositoryDetails, organizationUrl: string) =>
  new URL(`${organizationUrl}/repositories/${repositoryDetails.id}`);
