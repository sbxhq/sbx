import { EmailLayout } from "../email-layout.tsx";
import { hoursText } from "../hoursText.ts";
import { EmailText } from "../email-text.tsx";

export type ResetPasswordEmailProps = {
  /** How long the link works, as Better Auth is configured. */
  readonly expiresInHours: number;
  readonly appUrl: string;
  readonly name: string;
  readonly url: string;
};

export function ResetPasswordEmail({ appUrl, name, url, expiresInHours }: ResetPasswordEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Follow the link to choose a new password. It expires in ${hoursText(expiresInHours)}.`}
      heading="Reset your password"
      action={{ label: "Reset password", url: url }}
      note={`This link expires in ${hoursText(expiresInHours)}. If you didn't request this, you can safely ignore this email; your password stays the same.`}
    >
      <EmailText>Hi {name},</EmailText>
      <EmailText>
        We received a request to reset your sbx password. Follow the link below to choose a new one.
      </EmailText>
    </EmailLayout>
  );
}

ResetPasswordEmail.PreviewProps = {
  expiresInHours: 1,
  appUrl: "http://127.0.0.1:5173",
  name: "Ada Lovelace",
  url: "http://127.0.0.1:5173/api/auth/reset-password/preview-token?callbackURL=%2Freset-password",
};

export default ResetPasswordEmail;
