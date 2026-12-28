import type { ReactElement } from "react";
import { render } from "react-email";

import {
  ApiKeyCreatedEmail,
  type ApiKeyCreatedEmailProps,
} from "./emails/api-key-created-email.tsx";
import { AgentLinkEmail, type AgentLinkEmailProps } from "./emails/agent-link-email.tsx";
import { AddPasswordEmail, type AddPasswordEmailProps } from "./emails/add-password-email.tsx";
import {
  DeleteAccountEmail,
  type DeleteAccountEmailProps,
} from "./emails/delete-account-email.tsx";
import {
  ExistingAccountEmail,
  type ExistingAccountEmailProps,
} from "./emails/existing-account-email.tsx";
import { FeedbackEmail, type FeedbackEmailProps } from "./emails/feedback-email.tsx";
import { GitHubLinkedEmail, type GitHubLinkedEmailProps } from "./emails/github-linked-email.tsx";
import { InvitationEmail, type InvitationEmailProps } from "./emails/invitation-email.tsx";
import {
  PasswordChangedEmail,
  type PasswordChangedEmailProps,
} from "./emails/password-changed-email.tsx";
import {
  ResetPasswordEmail,
  type ResetPasswordEmailProps,
} from "./emails/reset-password-email.tsx";
import { VerifyEmail, type VerifyEmailProps } from "./emails/verify-email.tsx";

/** An email as it is sent: its subject, the HTML, and the same text for clients that want it. */
export type RenderedEmail = {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
};

const renderEmail = async (
  subject: string,
  reactElement: ReactElement,
): Promise<RenderedEmail> => ({
  subject,
  html: await render(reactElement),
  text: await render(reactElement, {
    plainText: true,
    htmlToTextOptions: { selectors: [{ selector: "h1", options: { uppercase: false } }] },
  }),
});

export const verifyEmail = (verifyEmailProps: VerifyEmailProps) =>
  renderEmail("Confirm your email address for sbx", <VerifyEmail {...verifyEmailProps} />);

export const resetPasswordEmail = (resetPasswordEmailProps: ResetPasswordEmailProps) =>
  renderEmail("Reset your sbx password", <ResetPasswordEmail {...resetPasswordEmailProps} />);

export const addPasswordEmail = (addPasswordEmailProps: AddPasswordEmailProps) =>
  renderEmail(
    "Add a password to your sbx account",
    <AddPasswordEmail {...addPasswordEmailProps} />,
  );

export const existingAccountEmail = (existingAccountEmailProps: ExistingAccountEmailProps) =>
  renderEmail(
    "You already have an sbx account",
    <ExistingAccountEmail {...existingAccountEmailProps} />,
  );

export const invitationEmail = (invitationEmailProps: InvitationEmailProps) =>
  renderEmail(
    `${invitationEmailProps.inviterName} invited you to join ${invitationEmailProps.organizationName} on sbx`,
    <InvitationEmail {...invitationEmailProps} />,
  );

export const passwordChangedEmail = (passwordChangedEmailProps: PasswordChangedEmailProps) =>
  renderEmail(
    "Your sbx password was changed",
    <PasswordChangedEmail {...passwordChangedEmailProps} />,
  );

export const gitHubLinkedEmail = (gitHubLinkedEmailProps: GitHubLinkedEmailProps) =>
  renderEmail(
    "GitHub was linked to your sbx account",
    <GitHubLinkedEmail {...gitHubLinkedEmailProps} />,
  );

export const apiKeyCreatedEmail = (apiKeyCreatedEmailProps: ApiKeyCreatedEmailProps) =>
  renderEmail(
    "New API key for your sbx account",
    <ApiKeyCreatedEmail {...apiKeyCreatedEmailProps} />,
  );

export const agentLinkEmail = (agentLinkEmailProps: AgentLinkEmailProps) =>
  renderEmail(
    `Link your ${agentLinkEmailProps.vendorName} account to sbx`,
    <AgentLinkEmail {...agentLinkEmailProps} />,
  );

export const feedbackEmail = (feedbackEmailProps: FeedbackEmailProps) =>
  renderEmail(
    `Feedback from ${feedbackEmailProps.name}`,
    <FeedbackEmail {...feedbackEmailProps} />,
  );

export const deleteAccountEmail = (deleteAccountEmailProps: DeleteAccountEmailProps) =>
  renderEmail("Delete your sbx account", <DeleteAccountEmail {...deleteAccountEmailProps} />);
