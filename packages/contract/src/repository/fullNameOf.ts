/** A repository's name as GitHub writes it, `owner/name`. */
export const fullNameOf = (repository: { readonly owner: string; readonly name: string }) =>
  // oxlint-disable-next-line sbx/repository-full-name -- the one place a full name is written
  `${repository.owner}/${repository.name}`;
