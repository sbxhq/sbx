import * as Schema from "effect/Schema";

const NonBlank = (message: string) => Schema.String.check(Schema.isPattern(/\S/, { message }));

export const EmailAddress = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, { message: "Enter an email address" }),
);

export const PersonName = NonBlank("Enter your name");

export const NewPassword = Schema.String.check(
  Schema.isMinLength(8, { message: "Use at least 8 characters" }),
);

export const EnteredPassword = Schema.String.check(
  Schema.isMinLength(1, { message: "Enter your password" }),
);

export const TeamName = NonBlank("Enter a team name");
