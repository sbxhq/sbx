import { atText } from "../atText.ts";
import { EmailLayout } from "../email-layout.tsx";
import { EmailText } from "../email-text.tsx";

export type PasswordChangedEmailProps = {
  readonly appUrl: string;
  readonly name: string;
  readonly at: Date;
};

export function PasswordChangedEmail({ appUrl, name, at }: PasswordChangedEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="The password for your sbx account was changed."
      heading="Your password was changed"
      action={{ label: "Reset password", url: `${appUrl}/forgot-password` }}
      note="If you didn't make this change, reset your password and contact support immediately."
    >
      <EmailText>Hi {name},</EmailText>
      <EmailText>The password for your sbx account was changed on {atText(at)}.</EmailText>
    </EmailLayout>
  );
}

PasswordChangedEmail.PreviewProps = {
  appUrl: "http://127.0.0.1:5173",
  name: "Ada Lovelace",
  at: new Date("2026-12-16T18:55:00Z"),
};

export default PasswordChangedEmail;
