import { EmailLayout } from "../email-layout.tsx";
import { hoursText } from "../hoursText.ts";
import { EmailText } from "../email-text.tsx";

export type AgentLinkEmailProps = {
  readonly appUrl: string;
  /** The vendor's name for the agent, such as Claude. */
  readonly vendorName: string;
  /** The address at the vendor that started the session, which this email goes to. */
  readonly email: string;
  readonly organizationName: string;
  readonly url: string;
  readonly expiresInHours: number;
};

export function AgentLinkEmail({
  appUrl,
  vendorName,
  email,
  organizationName,
  url,
  expiresInHours,
}: AgentLinkEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Link ${email} to sbx.`}
      heading={`Link ${email} to sbx`}
      action={{ label: "Link account", url }}
      note={`This link expires in ${hoursText(expiresInHours)}. Not you? Ignore this email.`}
    >
      <EmailText>
        Your {vendorName} sessions from it will run in {organizationName}'s sandboxes.
      </EmailText>
    </EmailLayout>
  );
}

AgentLinkEmail.PreviewProps = {
  appUrl: "http://127.0.0.1:5173",
  vendorName: "Claude",
  email: "ada@engines.example",
  organizationName: "Analytical Engines",
  url: "http://127.0.0.1:5173/agent-links/q2V8wZr0nF6xT1yPbC4kJ9hM3sD7aE5uLgNiOoXvWtR",
  expiresInHours: 24,
};

export default AgentLinkEmail;
