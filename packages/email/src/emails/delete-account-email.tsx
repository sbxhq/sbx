import { EmailLayout } from "../email-layout.tsx";
import { hoursText } from "../hoursText.ts";
import { EmailText } from "../email-text.tsx";

export type DeleteAccountEmailProps = {
  /** How long the link works, as Better Auth is configured. */
  readonly expiresInHours: number;
  readonly appUrl: string;
  readonly name: string;
  readonly url: string;
};

export function DeleteAccountEmail({ appUrl, name, url, expiresInHours }: DeleteAccountEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`Follow the link to delete your sbx account. It expires in ${hoursText(expiresInHours)}.`}
      heading="Delete your sbx account"
      action={{ label: "Review and delete", url: url }}
      note={`This link expires in ${hoursText(expiresInHours)}. If you didn't ask for this, ignore this email; your account stays as it is.`}
    >
      <EmailText>Hi {name},</EmailText>
      <EmailText>
        You asked to delete your sbx account. The link below takes you to sbx to confirm it.
      </EmailText>
      <EmailText>
        Your personal organization goes with its sandboxes, repositories, connections and secrets,
        as do your coding agent accounts. This can't be undone.
      </EmailText>
    </EmailLayout>
  );
}

DeleteAccountEmail.PreviewProps = {
  expiresInHours: 1,
  appUrl: "http://127.0.0.1:5173",
  name: "Ada Lovelace",
  url: "http://127.0.0.1:5173/delete-account?token=preview-token",
};

export default DeleteAccountEmail;
