import type { OrganizationId } from "@sbx/contract";
import * as Schema from "effect/Schema";

/** A folder in the secret store; segments hold letters, digits, `-` and `_` (what Infisical allows). */
export const SecretPath = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/u)),
  Schema.brand("SecretPath"),
);
export type SecretPath = typeof SecretPath.Type;

export const SecretName = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u)),
  Schema.brand("SecretName"),
);
export type SecretName = typeof SecretName.Type;

export const ROOT_SECRET_PATH = SecretPath.make("/");

/** A secret is named after its record's TypeID, whose prefix keeps names from colliding. */
export const organizationSecretPath = (organizationId: OrganizationId) =>
  SecretPath.make(`/${organizationId}`);
