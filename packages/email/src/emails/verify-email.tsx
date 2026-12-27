import { EmailLayout } from "../email-layout.tsx";
import { hoursText } from "../hoursText.ts";
import { EmailText } from "../email-text.tsx";

export type VerifyEmailProps = {
  /** How long the link works, as Better Auth is configured. */
  readonly expiresInHours: number;
  readonly appUrl: string;
  readonly name: string;
  readonly url: string;
};

export function VerifyEmail({ appUrl, name, url, expiresInHours }: VerifyEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="Confirm your email address to finish signing up for sbx."
      heading="Confirm your email address"
      action={{ label: "Confirm email address", url: url }}
      note={`This link expires in ${hoursText(expiresInHours)}. If you didn't sign up for sbx, you can safely ignore this email.`}
    >
      <EmailText>Hi {name},</EmailText>
      <EmailText>
        Follow the link below to confirm this email address and finish signing up for sbx.
      </EmailText>
    </EmailLayout>
  );
}

VerifyEmail.PreviewProps = {
  expiresInHours: 1,
  appUrl: "http://127.0.0.1:5173",
  name: "Ada Lovelace",
  url: "http://127.0.0.1:5173/api/auth/verify-email?token=eyJhbGciOiJIUzI1NiJ9.preview&callbackURL=%2F",
};

export default VerifyEmail;
