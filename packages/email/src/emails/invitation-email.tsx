import { EmailLayout } from "../email-layout.tsx";
import { hoursText } from "../hoursText.ts";
import { EmailLink } from "../email-link.tsx";
import { EmailText } from "../email-text.tsx";

export type InvitationEmailProps = {
  /** How long the link works, as Better Auth is configured. */
  readonly expiresInHours: number;
  readonly appUrl: string;
  readonly inviterName: string;
  readonly inviterEmail: string;
  readonly organizationName: string;
  readonly url: string;
};

export function InvitationEmail({
  appUrl,
  inviterName,
  inviterEmail,
  organizationName,
  url,
  expiresInHours,
}: InvitationEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${inviterName} invited you to join ${organizationName} on sbx.`}
      heading={`You've been invited to ${organizationName}`}
      action={{ label: "Accept invitation", url }}
      note={`This invitation expires in ${hoursText(expiresInHours)}. If you weren't expecting it, you can safely ignore this email.`}
    >
      <EmailText>
        {inviterName} (<EmailLink href={`mailto:${inviterEmail}`}>{inviterEmail}</EmailLink>)
        invited you to join {organizationName} on sbx. Sign up or sign in with this email address to
        accept.
      </EmailText>
    </EmailLayout>
  );
}

InvitationEmail.PreviewProps = {
  expiresInHours: 48,
  appUrl: "http://127.0.0.1:5173",
  inviterName: "Grace Hopper",
  inviterEmail: "grace@example.com",
  organizationName: "Analytical Engines",
  url: "http://127.0.0.1:5173/invitations/invitation_01kcm5qz8tf0x9w3y6h2b7d4ne",
};

export default InvitationEmail;
