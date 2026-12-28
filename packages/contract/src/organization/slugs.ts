import * as Schema from "effect/Schema";

/**
 * Every first part of a path that sbx uses itself, so no organization's slug can take it: the web
 * app's pages outside an organization, the server's, the files the web app serves, and some kept
 * for later. `tools/api-checks/reserved-slugs.test.ts` fails when a top-level route, a public file
 * or an API path is missing here.
 */
export const ReservedSlug = Schema.Literals([
  "account",
  "accounts",
  "admin",
  "agent-links",
  "api",
  "app",
  "assets",
  "billing",
  "blog",
  "cdn-cgi",
  "dashboard",
  "delete-account",
  "device",
  "docs",
  "email",
  "forgot-password",
  "get-started",
  "health",
  "help",
  "invitations",
  "login",
  "logos",
  "logout",
  "new",
  "onboarding",
  "organizations",
  "pricing",
  "privacy",
  "repositories",
  "reset-password",
  "sandboxes",
  "sbx",
  "settings",
  "sign-in",
  "sign-out",
  "sign-up",
  "signup",
  "src",
  "static",
  "status",
  "support",
  "team",
  "teams",
  "terms",
  "www",
]);
export type ReservedSlug = typeof ReservedSlug.Type;

const isReservedSlug = Schema.is(ReservedSlug);

const SLUG_MAX_LENGTH = 40;
/** `-` and three characters, the suffix a taken slug gets. */
const SUFFIX_LENGTH = 4;
/** How many suffixes there are, for the random number `slugCandidateOf` takes. */
export const SLUG_SUFFIXES = 36 ** (SUFFIX_LENGTH - 1);

/** Tries of a slug with a random suffix before giving up, which only a full namespace reaches. */
export const MAX_SLUG_ATTEMPTS = 10;

/**
 * The first part of every path of an organization's pages, `/<slug>/sandboxes`. A personal
 * organization has one like a team: sbx has no usernames.
 */
export const OrganizationSlug = Schema.String.check(
  Schema.isMaxLength(SLUG_MAX_LENGTH, { message: `${SLUG_MAX_LENGTH} characters max` }),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: "Use lowercase letters, digits and hyphens between them",
  }),
  Schema.makeFilter((slug: string) => !isReservedSlug(slug) || "sbx uses this name itself"),
);
export type OrganizationSlug = typeof OrganizationSlug.Type;

/**
 * A name as a slug: lowercase, accents dropped, every other run of characters a hyphen, cut to
 * the length a slug may have. Empty when nothing of it is left. The migration that gave existing
 * organizations their slugs does the same in SQL (`drizzle/*_workspace_slugs.sql`).
 */
export const slugBaseOf = (name: string) =>
  name
    .toLowerCase()
    .replaceAll("ı", "i")
    .replaceAll("ø", "o")
    .replaceAll("ł", "l")
    .replaceAll("đ", "d")
    .normalize("NFKD")
    .replaceAll(/[̀-ͯ]/g, "")
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/, "");

/** A personal organization's: the person's name, else what comes before the @ of their email. */
export const personalSlugBaseOf = (person: { readonly name: string; readonly email: string }) =>
  slugBaseOf(person.name) || slugBaseOf(person.email.split("@")[0] ?? "") || "workspace";

/** A team's, from its name. */
export const teamSlugBaseOf = (name: string) => slugBaseOf(name) || "team";

/**
 * The slug to try: the base on the first try unless sbx reserves it, then the base with a short
 * suffix (`batuhan-4f2`) from `random`, a whole number below `SLUG_SUFFIXES`.
 */
export const slugCandidateOf = (base: string, attempt: number, random: number) => {
  if (attempt === 0 && !isReservedSlug(base)) return base;
  const suffix = (random % SLUG_SUFFIXES).toString(36).padStart(SUFFIX_LENGTH - 1, "0");
  return `${base.slice(0, SLUG_MAX_LENGTH - SUFFIX_LENGTH).replace(/-+$/, "")}-${suffix}`;
};
