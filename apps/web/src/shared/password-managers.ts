/**
 * Keeps password managers (1Password, LastPass, Bitwarden, Dashlane) from offering to fill or save
 * an input: sbx's forms take keys and names pasted from elsewhere, never a sign-in of the person's.
 */
export const IGNORED_BY_PASSWORD_MANAGERS = {
  autoComplete: "off",
  "data-1p-ignore": true,
  "data-lpignore": "true",
  "data-bwignore": true,
  "data-form-type": "other",
} as const;
