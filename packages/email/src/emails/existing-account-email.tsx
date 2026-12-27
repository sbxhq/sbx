import { EmailLayout } from "../email-layout.tsx";
import { EmailLink } from "../email-link.tsx";
import { EmailText } from "../email-text.tsx";

export type ExistingAccountEmailProps = {
  readonly appUrl: string;
  readonly name: string;
};

export function ExistingAccountEmail({ appUrl, name }: ExistingAccountEmailProps) {
  return (
    <EmailLayout
      appUrl={appUrl}
      preview="Someone tried to sign up for sbx with this address."
      heading="You already have an account"
      action={{ label: "Sign in", url: `${appUrl}/sign-in` }}
      afterAction={
        <EmailText>
          Forgot your password? <EmailLink href={`${appUrl}/forgot-password`}>Reset it</EmailLink>.
        </EmailText>
      }
      note="If it wasn't you, you can safely ignore this email; nothing changed."
    >
      <EmailText>Hi {name},</EmailText>
      <EmailText>
        Someone tried to sign up for sbx with this email address, which already has an account. If
        that was you, sign in instead.
      </EmailText>
    </EmailLayout>
  );
}

ExistingAccountEmail.PreviewProps = { appUrl: "http://127.0.0.1:5173", name: "Ada Lovelace" };

export default ExistingAccountEmail;
