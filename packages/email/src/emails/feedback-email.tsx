import { Fragment } from "react";
import { Hr, Section, Text } from "react-email";

import { atText } from "../atText.ts";
import { EmailLayout } from "../email-layout.tsx";
import { EmailText } from "../email-text.tsx";
import { light, monoFont } from "../theme.ts";

export type FeedbackEmailProps = {
  readonly appUrl: string;
  readonly name: string;
  /** None for a sandbox nobody created (a pull request's). */
  readonly email: string | null;
  readonly userId: string | null;
  readonly organizationName: string;
  readonly organizationId: string;
  readonly note: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly at: Date;
};

// What the team reads each field as; a field sbx doesn't name here is shown by its own name.
const fieldLabels: Readonly<Record<string, string>> = {
  type: "About",
  source: "From",
  page: "Page",
  browser: "Browser",
  viewport: "Window",
  language: "Language",
  "time-zone": "Time zone",
  theme: "Theme",
  sandbox: "Sandbox",
  repository: "Repository",
  branch: "Branch",
  application: "App",
  version: "sbx version",
  os: "System",
  recording: "Recording",
};

// "Chrome 156 on Linux" from a user agent, so the detailLine reads at a glance; the whole string follows.
const browserNames = [
  ["Edg/", "Edge"],
  ["Firefox/", "Firefox"],
  ["Chrome/", "Chrome"],
  ["Version/", "Safari"],
] as const;
const systemNames = [
  ["Windows", "Windows"],
  ["Android", "Android"],
  ["iPhone", "iOS"],
  ["iPad", "iPadOS"],
  ["Mac OS X", "macOS"],
  ["Linux", "Linux"],
] as const;
function browserOf(userAgent: string) {
  const browser = browserNames.find(([token]) => userAgent.includes(token));
  const system = systemNames.find(([token]) => userAgent.includes(token));
  if (browser === undefined) return undefined;
  const version = userAgent.split(browser[0])[1]?.split(/[.\s]/u)[0] ?? "";
  const summary = `${browser[1]} ${version}`.trim();
  if (system === undefined) return summary;
  return `${summary} on ${system[1]}`;
}

export function FeedbackEmail({
  appUrl,
  name,
  email,
  userId,
  organizationName,
  organizationId,
  note,
  fields,
  at,
}: FeedbackEmailProps) {
  const paragraphs = note.trim().split(/\n\s*\n/u);
  const { replay, errors, ...details } = fields;
  let action = { label: "Open sbx", url: appUrl };
  if (email !== null) action = { label: `Reply to ${name}`, url: `mailto:${email}` };
  if (replay !== undefined) action = { label: "Watch the session", url: replay };
  let replyNote = "Nobody to reply to: no person sent this.";
  if (email !== null) replyNote = `Reply to this email to answer ${name}.`;
  const sender = [email, organizationName, atText(at)].filter((part) => part !== null).join(" · ");
  // A note from the web says whether it has a recording, so a missing one never looks like a bug.
  const detailLines: Array<{
    readonly label: string;
    readonly value: string;
    readonly userAgent?: string;
    readonly mono?: boolean;
  }> = Object.entries(details).map(([field, value]) => {
    const label = fieldLabels[field] ?? field;
    if (field !== "browser") return { label, value };
    const summary = browserOf(value);
    if (summary === undefined) return { label, value };
    return { label, value: summary, userAgent: value };
  });
  if (replay === undefined && fields.source === "web")
    detailLines.push({
      label: "Recording",
      value: "None: PostHog records only in production, with consent",
    });
  if (userId !== null) detailLines.push({ label: "User", value: userId, mono: true });
  detailLines.push({ label: "Organization", value: organizationId, mono: true });
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={note.trim().slice(0, 140)}
      heading={`Feedback from ${name}`}
      action={action}
      note={replyNote}
      toSupport
      afterAction={
        <>
          <Hr className="rule" style={{ borderColor: light.border, margin: "0 0 16px" }} />
          <table cellPadding={0} cellSpacing={0} role="presentation" style={{ width: "100%" }}>
            <tbody>
              {detailLines.map((detailLine) => (
                <tr key={detailLine.label}>
                  <td
                    className="muted"
                    style={{ ...cell, color: light.muted, width: "112px", whiteSpace: "nowrap" }}
                  >
                    {detailLine.label}
                  </td>
                  <td className="text" style={{ ...cell, color: light.text }}>
                    {detailLine.mono === true && <span style={mono}>{detailLine.value}</span>}
                    {detailLine.mono !== true && detailLine.value}
                    {detailLine.userAgent !== undefined && (
                      <span
                        className="muted"
                        style={{ ...mono, color: light.muted, display: "block" }}
                      >
                        {detailLine.userAgent}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {errors !== undefined && (
            <>
              <Text
                className="muted"
                style={{
                  color: light.muted,
                  fontSize: "13px",
                  lineHeight: "20px",
                  margin: "20px 0 6px",
                }}
              >
                Recent errors
              </Text>
              <Text
                className="page text"
                style={{
                  ...mono,
                  backgroundColor: light.page,
                  borderRadius: "8px",
                  color: light.text,
                  margin: "0 0 24px",
                  padding: "12px 14px",
                }}
              >
                <Lines text={errors} />
              </Text>
            </>
          )}
        </>
      }
    >
      <Text
        className="muted"
        style={{ color: light.muted, fontSize: "13px", lineHeight: "20px", margin: "-12px 0 20px" }}
      >
        {sender}
      </Text>
      <Section
        className="rule"
        style={{ borderLeft: `3px solid ${light.border}`, paddingLeft: "16px" }}
      >
        {paragraphs.map((paragraph, paragraphIndex) => (
          <EmailText key={paragraphIndex}>
            <Lines text={paragraph} />
          </EmailText>
        ))}
      </Section>
    </EmailLayout>
  );
}

const cell = {
  fontSize: "13px",
  lineHeight: "20px",
  padding: "5px 12px 5px 0",
  verticalAlign: "top",
  wordBreak: "break-word",
} as const;
const mono = { fontFamily: monoFont, fontSize: "12px", lineHeight: "18px" } as const;

function Lines({ text }: { readonly text: string }) {
  return text.split("\n").map((line, lineIndex) => (
    <Fragment key={lineIndex}>
      {lineIndex > 0 && <br />}
      {line}
    </Fragment>
  ));
}

FeedbackEmail.PreviewProps = {
  appUrl: "http://127.0.0.1:5173",
  name: "Ada Lovelace",
  email: "ada@example.com",
  userId: "user_01kdgx4yq1fsqbx6p8ex3vw5mj",
  organizationName: "Engines",
  organizationId: "organization_01kdgx4yq1fsqbx6p8ex3vw5mk",
  note: "- sbx recipe check refused `size: xlarge`, which the guide lists.\n- sbx service list printed nothing for Neon.\n\nThe rest went smoothly.",
  fields: {
    source: "web",
    page: "http://127.0.0.1:5173/repositories",
    browser: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/143.0",
    viewport: "1440x900 at 2x",
    "time-zone": "Europe/Berlin",
    errors: "2026-12-28T18:54:10.000Z query: Not Found",
    replay: "https://us.posthog.com/project/822813/replay/0194",
  },
  at: new Date("2026-12-28T18:55:00Z"),
};

export default FeedbackEmail;
