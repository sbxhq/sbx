import { EmailLayout } from "../email-layout.tsx";
import { hoursText } from "../hoursText.ts";
import { EmailText } from "../email-text.tsx";

export type AddPasswordEmailProps = {
  /** How long the link works, as Better Auth is configured. */
  readonly expiresInHours: number;
  readonly appUrl: string;
  readonly name: string;
  readonly url: string;
};

export function AddPasswordEmail({ appUrl, name, url, expiresInHours }: AddPasswordEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="Sign in to sbx with a password as well as GitHub."
      heading="Add a password"
      action={{ label: "Add password", url: url }}
      note={`This link expires in ${hoursText(expiresInHours)}. If you didn't request this, you can safely ignore this email; you'll keep signing in with GitHub.`}
    >
      <EmailText>Hi {name},</EmailText>
      <EmailText>
        We received a request to add a password to your sbx account, which signs in with GitHub.
        Follow the link below to choose one.
      </EmailText>
    </EmailLayout>
  );
}

AddPasswordEmail.PreviewProps = {
  expiresInHours: 1,
  appUrl: "http://127.0.0.1:5173",
  name: "Ada Lovelace",
  url: "http://127.0.0.1:5173/api/auth/reset-password/preview-token?callbackURL=%2Freset-password",
};

export default AddPasswordEmail;
