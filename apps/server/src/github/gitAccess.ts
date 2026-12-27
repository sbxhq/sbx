import { fullNameOf } from "@sbx/contract";
import * as Data from "effect/Data";
import * as Base64 from "effect/encoding/Base64";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

/** A repository as sbx records it: GitHub's ids, once it was added through the App. */
export const RepositoryOnGitHub = Schema.Struct({
  owner: Schema.String,
  name: Schema.String,
  githubId: Schema.NullOr(Schema.Int),
  githubInstallationId: Schema.NullOr(Schema.Int),
});
export type RepositoryOnGitHub = typeof RepositoryOnGitHub.Type;

/**
 * How git reads a repository: with an installation token, or anonymously, with why when sbx wanted
 * a token and GitHub gave none.
 */
export type GitAccess = Data.TaggedEnum<{
  InstallationToken: { readonly token: Redacted.Redacted };
  Anonymous: { readonly refusal: string | null };
}>;
export const GitAccess = Data.taggedEnum<GitAccess>();

export const cloneUrlOf = (owner: string, name: string) =>
  `https://github.com/${fullNameOf({ owner, name })}.git`;

/**
 * The git setting that sends the token with requests to the repository's URL and to no other, so
 * a recipe that clones another repository from GitHub still does so anonymously. Git doesn't store
 * it in the checkout.
 */
export const GitAuthorization = Schema.Struct({
  key: Schema.String,
  value: Schema.String,
  /** The part of `value` no log may show. */
  credentials: Schema.String,
});
export type GitAuthorization = typeof GitAuthorization.Type;

/** What git reads a repository with: the header's setting, or none and why when sbx wanted one. */
export const RepositoryAccess = Schema.Struct({
  authorization: Schema.NullOr(GitAuthorization),
  refusal: Schema.NullOr(Schema.String),
});
export type RepositoryAccess = typeof RepositoryAccess.Type;

export const ANONYMOUS_ACCESS: RepositoryAccess = { authorization: null, refusal: null };

export const repositoryAccessOf = (
  repositoryOnGitHub: RepositoryOnGitHub,
  gitAccess: GitAccess,
): RepositoryAccess =>
  GitAccess.$match(gitAccess, {
    Anonymous: ({ refusal }) => ({ authorization: null, refusal }),
    InstallationToken: ({ token }) => {
      const credentials = Base64.encode(`x-access-token:${Redacted.value(token)}`);
      return {
        authorization: {
          key: `http.${cloneUrlOf(repositoryOnGitHub.owner, repositoryOnGitHub.name)}.extraheader`,
          value: `AUTHORIZATION: basic ${credentials}`,
          credentials,
        },
        refusal: null,
      };
    },
  });

/** Goes before what git printed, so a failed clone or fetch says why it read anonymously. */
export const refusalNoteOf = (repositoryAccess: RepositoryAccess) => {
  if (repositoryAccess.refusal === null) return "";
  return `${repositoryAccess.refusal}\n`;
};

/**
 * The setting as `exec`'s env, which reaches the VM only in the command's script, never in a
 * provider's arguments; its value is a secret, so a command's output never shows it.
 */
export const gitAuthorizationEnvOf = (
  gitAuthorization: GitAuthorization | null,
): Record<string, string | Redacted.Redacted> => {
  if (gitAuthorization === null) return {};
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: gitAuthorization.key,
    GIT_CONFIG_VALUE_0: Redacted.make(gitAuthorization.value),
  };
};

export const withoutCredentials = (text: string, gitAuthorization: GitAuthorization | null) => {
  if (gitAuthorization === null) return text;
  return text.replaceAll(gitAuthorization.credentials, "***");
};
