import * as Schema from "effect/Schema";

import { slugBaseOf } from "../organization/slugs.ts";

/** The idle timeout's bounds, in minutes: what `IdleTimeoutMinutes` accepts. */
export const IDLE_TIMEOUT_MINUTES = { minimum: 5, maximum: 24 * 60 } as const;

/** Short enough to stay whole in an SSH host, after the repository's name. */
export const SANDBOX_NAME_LENGTH = 40;

/**
 * What a person calls a sandbox. Its SSH host is made of the letters and digits in it, so it needs
 * one at least.
 */
export const SandboxName = Schema.String.check(
  Schema.isMaxLength(SANDBOX_NAME_LENGTH, { message: `${SANDBOX_NAME_LENGTH} characters max` }),
  Schema.isPattern(/^(?!\s)[^\p{Cc}]*(?<!\s)$/u, {
    message: "Enter a name on one line, without spaces around it",
  }),
  Schema.makeFilter(
    (name: string) => slugBaseOf(name) !== "" || "Use a letter from a to z or a digit",
  ),
);
