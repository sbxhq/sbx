import { atText } from "../atText.ts";
import { EmailLayout } from "../email-layout.tsx";
import { EmailText } from "../email-text.tsx";

export type ApiKeyCreatedEmailProps = {
  readonly appUrl: string;
  readonly name: string;
  readonly keyName: string;
  readonly at: Date;
};

export function ApiKeyCreatedEmail({ appUrl, name, keyName, at }: ApiKeyCreatedEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`An API key named "${keyName}" was created for your sbx account.`}
      heading="New API key"
      action={{ label: "Review CLI sign-ins", url: `${appUrl}/settings/profile` }}
      note="If you didn't create it, delete the key in your account settings and contact support immediately."
    >
      <EmailText>Hi {name},</EmailText>
      <EmailText>
        An API key named &ldquo;{keyName}&rdquo; was created for your sbx account on {atText(at)}.
      </EmailText>
    </EmailLayout>
  );
}

ApiKeyCreatedEmail.PreviewProps = {
  appUrl: "http://127.0.0.1:5173",
  name: "Ada Lovelace",
  keyName: "adas-macbook-pro",
  at: new Date("2026-12-16T18:55:00Z"),
};

export default ApiKeyCreatedEmail;
