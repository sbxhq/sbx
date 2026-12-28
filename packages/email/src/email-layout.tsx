import type { ReactNode } from "react";
import {
  Body,
  Button,
  Container,
  Font,
  Head,
  Heading,
  Hr,
  Html,
  Img,
  Link,
  Preview,
  Section,
  Text,
} from "react-email";

import { EmailText } from "./email-text.tsx";
import { dark, headingFont, light, monoFont, sansFont } from "./theme.ts";

// React Email's <Font> also sets every element's font, so only the body font, Inter, uses it; the
// heading and the link take theirs from these, by name.
const brandFonts = (fonts: string) => `
@font-face {
  font-family: 'Outfit';
  font-style: normal;
  font-weight: 100 900;
  src: url(${fonts}/outfit-latin-wght-normal.woff2) format('woff2');
}
@font-face {
  font-family: 'JetBrains Mono';
  font-style: normal;
  font-weight: 100 800;
  src: url(${fonts}/jetbrains-mono-latin-wght-normal.woff2) format('woff2');
}
`;

// Clients that follow the system's dark mode (Apple Mail, Outlook on Apple devices) read this;
// the rest show the light design, or darken it themselves.
const darkMode = `
@media (prefers-color-scheme: dark) {
  .page, .page > table > tbody > tr > td { background-color: ${dark.page} !important; }
  .card { background-color: ${dark.card} !important; border-color: ${dark.border} !important; }
  .text { color: ${dark.text} !important; }
  .muted { color: ${dark.muted} !important; }
  .rule { border-color: ${dark.border} !important; }
  .button { background-color: ${dark.button} !important; color: ${dark.buttonText} !important; }
  .logo-light { display: none !important; }
  .logo-dark { display: block !important; max-height: none !important; overflow: visible !important; }
}
`;

export function EmailLayout(props: {
  /** The app's origin, which serves the logo and fonts and receives the links. */
  readonly appUrl: string;
  /** The line inboxes show after the subject. */
  readonly preview: string;
  readonly heading: string;
  readonly children: ReactNode;
  readonly action: { readonly label: string; readonly url: string };
  /** What follows the button, such as a second link. */
  readonly afterAction?: ReactNode;
  /** Why the person got this, and what to do if they didn't ask for it. */
  readonly note?: string;
  /** Sent to sbx's own support inbox, so it doesn't point the reader there. */
  readonly toSupport?: boolean;
}) {
  const fonts = `${props.appUrl}/email/fonts`;
  let footerMargin = "4px 4px 0";
  if (props.toSupport === true) footerMargin = "20px 4px 0";
  return (
    <Html lang="en">
      <Head>
        <meta name="color-scheme" content="light dark" />
        <meta name="supported-color-schemes" content="light dark" />
        <Font
          fontFamily="Inter"
          fallbackFontFamily={["Helvetica", "Arial", "sans-serif"]}
          webFont={{ url: `${fonts}/inter-latin-wght-normal.woff2`, format: "woff2" }}
          fontWeight="100 900"
        />
        <style>{brandFonts(fonts)}</style>
        <style>{darkMode}</style>
      </Head>
      <Preview>{props.preview}</Preview>
      <Body
        className="page"
        style={{
          backgroundColor: light.page,
          margin: 0,
          padding: "40px 12px",
          fontFamily: sansFont,
        }}
      >
        <Container style={{ maxWidth: "520px", width: "100%" }}>
          <Section data-skip-in-text style={{ padding: "0 4px 24px" }}>
            <Link href={props.appUrl}>
              <Img
                className="logo-light"
                src={`${props.appUrl}/email/sbx-wordmark.png`}
                width="93"
                height="28"
                alt="sbx"
              />
              {/* Hidden until the dark-mode rule shows it. */}
              <div
                className="logo-dark"
                style={{ display: "none", maxHeight: 0, overflow: "hidden" }}
              >
                <Img
                  src={`${props.appUrl}/email/sbx-wordmark-white.png`}
                  width="93"
                  height="28"
                  alt="sbx"
                />
              </div>
            </Link>
          </Section>
          <Section
            className="card"
            style={{
              backgroundColor: light.card,
              border: `1px solid ${light.border}`,
              borderRadius: "12px",
              padding: "36px 36px 28px",
            }}
          >
            <Heading
              as="h1"
              className="text"
              style={{
                color: light.text,
                fontFamily: headingFont,
                fontSize: "24px",
                fontWeight: 600,
                lineHeight: "32px",
                letterSpacing: "-0.01em",
                margin: "0 0 20px",
              }}
            >
              {props.heading}
            </Heading>
            {props.children}
            <Section style={{ margin: "28px 0" }}>
              <Button
                className="button"
                href={props.action.url}
                style={{
                  backgroundColor: light.button,
                  color: light.buttonText,
                  borderRadius: "8px",
                  fontFamily: sansFont,
                  fontSize: "15px",
                  fontWeight: 600,
                  lineHeight: "20px",
                  padding: "12px 20px",
                  textDecoration: "none",
                }}
              >
                {props.action.label}
              </Button>
            </Section>
            {props.afterAction}
            {props.note !== undefined && <EmailText muted>{props.note}</EmailText>}
            {/* The plain text already has the link next to the button's label, and a mail link
                has no URL to paste into a browser. */}
            {!props.action.url.startsWith("mailto:") && (
              <Section data-skip-in-text>
                <Hr className="rule" style={{ borderColor: light.border, margin: "24px 0 20px" }} />
                <Text
                  className="muted"
                  style={{
                    color: light.muted,
                    fontSize: "13px",
                    lineHeight: "20px",
                    margin: "0 0 4px",
                  }}
                >
                  Or copy and paste this URL into your browser:
                </Text>
                <Link
                  className="muted"
                  href={props.action.url}
                  style={{
                    color: light.muted,
                    fontFamily: monoFont,
                    fontSize: "12px",
                    lineHeight: "18px",
                    textDecoration: "underline",
                    wordBreak: "break-all",
                  }}
                >
                  {props.action.url}
                </Link>
              </Section>
            )}
          </Section>
          {props.toSupport !== true && (
            <Text
              className="muted"
              style={{
                color: light.muted,
                fontSize: "12px",
                lineHeight: "18px",
                margin: "20px 4px 0",
              }}
            >
              Questions? Email{" "}
              <Link
                className="muted"
                href="mailto:support@getsbx.com"
                style={{ color: light.muted, textDecoration: "underline" }}
              >
                support@getsbx.com
              </Link>
              .
            </Text>
          )}
          <Text
            data-skip-in-text
            className="muted"
            style={{
              color: light.muted,
              fontSize: "12px",
              lineHeight: "18px",
              margin: footerMargin,
            }}
          >
            sbx ·{" "}
            <Link
              className="muted"
              href="https://getsbx.com"
              style={{ color: light.muted, textDecoration: "underline" }}
            >
              getsbx.com
            </Link>
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
