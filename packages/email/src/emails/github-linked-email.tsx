import { atText } from "../atText.ts";
import { EmailLayout } from "../email-layout.tsx";
import { EmailText } from "../email-text.tsx";

export type GitHubLinkedEmailProps = {
  readonly appUrl: string;
  readonly name: string;
  readonly at: Date;
};

export function GitHubLinkedEmail({ appUrl, name, at }: GitHubLinkedEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="A GitHub account was linked to your sbx account."
      heading="GitHub was linked to your account"
      action={{ label: "Review account", url: `${appUrl}/settings/profile` }}
      note="If you didn't do this, unlink GitHub in your account settings and contact support immediately."
    >
      <EmailText>Hi {name},</EmailText>
      <EmailText>A GitHub account was linked to your sbx account on {atText(at)}.</EmailText>
    </EmailLayout>
  );
}

GitHubLinkedEmail.PreviewProps = {
  appUrl: "http://127.0.0.1:5173",
  name: "Ada Lovelace",
  at: new Date("2026-12-16T18:55:00Z"),
};

export default GitHubLinkedEmail;
