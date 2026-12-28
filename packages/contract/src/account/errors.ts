import * as Schema from "effect/Schema";

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { message: Schema.String },
  { httpApiStatus: 401 },
) {}

export class OrganizationNotFound extends Schema.TaggedError<OrganizationNotFound>()(
  "OrganizationNotFound",
  { message: Schema.String },
  { httpApiStatus: 404 },
) {}

/** What stands in the way of deleting the account, and what to do about it. */
export class AccountDeletionRefused extends Schema.TaggedError<AccountDeletionRefused>()(
  "AccountDeletionRefused",
  { message: Schema.String },
  { httpApiStatus: 409 },
) {}

/** The link from the deletion email was used, has expired, or was sent to someone else. */
export class AccountDeletionLinkInvalid extends Schema.TaggedError<AccountDeletionLinkInvalid>()(
  "AccountDeletionLinkInvalid",
  { message: Schema.String },
  { httpApiStatus: 400 },
) {}
