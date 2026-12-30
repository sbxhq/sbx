import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import * as Schema from "effect/Schema";

import { fetchWithEarlyReads } from "../shared/early-reads.ts";

export const authClient = createAuthClient({
  plugins: [organizationClient()],
  fetchOptions: { customFetchImpl: fetchWithEarlyReads },
});

export class AuthError extends Error {
  readonly code: string | undefined;
  /** The answer's HTTP status; none when the server answered without data. */
  readonly status: number | undefined;

  constructor(code: string | undefined, message: string, status?: number) {
    super(message);
    this.name = "AuthError";
    this.code = code;
    this.status = status;
  }
}

type AuthResult<A> =
  | { readonly data: A; readonly error: null }
  | {
      readonly data: null;
      readonly error: {
        readonly code?: string | undefined;
        readonly message?: string | undefined;
        readonly status: number;
        readonly statusText: string;
      };
    };

export const authCall = async <A>(call: Promise<AuthResult<A>>): Promise<NonNullable<A>> => {
  const authResponse = await call;
  if (authResponse.error !== null) {
    throw new AuthError(
      authResponse.error.code,
      authResponse.error.message ?? authResponse.error.statusText,
      authResponse.error.status,
    );
  }
  if (authResponse.data === null || authResponse.data === undefined) {
    throw new AuthError(undefined, "The server answered without data");
  }
  return authResponse.data;
};

/** TanStack Query's errors are `Error`s. */
export const errorMessage = (error: Error): string => error.message;

/** Where to go once signed in, and what Better Auth says went wrong signing in with GitHub. */
export const RedirectSearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    redirect: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
  }),
);

export const pathInsideApp = (redirect: string | undefined): string => {
  if (redirect === undefined || !redirect.startsWith("/") || redirect.startsWith("//")) return "/";
  return redirect;
};

/** The token from the link in the deletion email. */
export const DeleteAccountSearch = Schema.toStandardSchemaV1(
  Schema.Struct({ token: Schema.optional(Schema.String) }),
);

/** Better Auth sends an expired or used password link here with `error=INVALID_TOKEN` and no token. */
export const ResetPasswordSearch = Schema.toStandardSchemaV1(
  Schema.Struct({
    token: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
  }),
);
