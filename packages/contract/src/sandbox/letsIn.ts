import type { UserId } from "../ids.ts";

/**
 * Whether a member of the sandbox's organization gets into it over SSH. A sign-in made in a
 * sandbox is usable by everyone who gets in, so a sandbox a person creates is theirs alone and
 * nobody shares it; a pull request's, which has no creator, is the organization's.
 */
export const letsIn = (sandbox: { readonly createdByUserId: UserId | null }, userId: UserId) =>
  sandbox.createdByUserId === null || sandbox.createdByUserId === userId;
