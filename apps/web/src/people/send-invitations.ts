import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import { EmailAddress, type OrganizationId, type OrganizationRole } from "@sbx/contract";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { authCall, authClient } from "../account/auth-client.ts";

const decodeEmailAddress = Schema.decodeOption(EmailAddress);

/** The addresses in a field that takes several, apart by commas, spaces or lines, each once. */
export const emailsIn = (entered: string): ReadonlyArray<string> => [
  ...new Set(
    entered
      .toLowerCase()
      .split(/[\s,;]+/)
      .filter((email) => email !== ""),
  ),
];

/** One or more email addresses in one field. */
export const InvitedEmails = Schema.String.check(
  Schema.makeFilter((entered) => {
    const emails = emailsIn(entered);
    if (emails.length === 0) return "Enter an email address";
    const refused = emails.find((email) => Option.isNone(decodeEmailAddress(email)));
    if (refused === undefined) return undefined;
    return `${refused} isn't an email address`;
  }),
);

/** Invites each address, and answers with those that failed and why the first did. */
export const sendInvitations = async (invited: {
  emails: ReadonlyArray<string>;
  role: OrganizationRole;
  organizationId: OrganizationId;
}) => {
  const unsent: Array<string> = [];
  let failure: Error | null = null;
  for (const email of invited.emails) {
    try {
      // One after another, so the plan's seats and the mail service see them in order.
      // oxlint-disable-next-line no-await-in-loop -- the order above
      await authCall(
        authClient.organization.inviteMember({
          email,
          role: invited.role,
          organizationId: invited.organizationId,
        }),
      );
      captureAnalyticsEvent("teammate invited", { role: invited.role });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      unsent.push(email);
      failure ??= error;
    }
  }
  return { unsent, failure };
};
