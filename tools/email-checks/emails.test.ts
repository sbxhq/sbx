import {
  addPasswordEmail,
  agentLinkEmail,
  apiKeyCreatedEmail,
  deleteAccountEmail,
  existingAccountEmail,
  feedbackEmail,
  gitHubLinkedEmail,
  invitationEmail,
  passwordChangedEmail,
  resetPasswordEmail,
  verifyEmail,
} from "@sbx/email";
import { describe, expect, it } from "vite-plus/test";

const appUrl = "https://app.example.com";
// An ampersand, so a link that isn't escaped in the HTML or is escaped in the text shows.
const url = `${appUrl}/api/auth/verify?token=abc.def&callbackURL=%2F`;
const name = "Ada <b>Lovelace</b> & Co";
// Late in the evening UTC, so a date formatted in another time zone shows the wrong day.
const at = new Date("2026-03-01T23:30:00Z");

const renderedEmails = async () => ({
  verify: await verifyEmail({ appUrl, name, url, expiresInHours: 2 }),
  resetPassword: await resetPasswordEmail({ appUrl, name, url, expiresInHours: 3 }),
  addPassword: await addPasswordEmail({ appUrl, name, url, expiresInHours: 1 }),
  deleteAccount: await deleteAccountEmail({ appUrl, name, url, expiresInHours: 4 }),
  existingAccount: await existingAccountEmail({ appUrl, name }),
  invitation: await invitationEmail({
    appUrl,
    inviterName: name,
    inviterEmail: "ada@example.com",
    organizationName: "Engines & Co",
    url,
    expiresInHours: 48,
  }),
  passwordChanged: await passwordChangedEmail({ appUrl, name, at }),
  gitHubLinked: await gitHubLinkedEmail({ appUrl, name, at }),
  apiKeyCreated: await apiKeyCreatedEmail({ appUrl, name, keyName: "ada's <laptop>", at }),
  agentLink: await agentLinkEmail({
    appUrl,
    vendorName: "Claude",
    email: "ada@example.com",
    organizationName: "Engines & Co",
    url,
    expiresInHours: 24,
  }),
  feedback: await feedbackEmail({
    appUrl,
    name,
    email: "ada@example.com",
    userId: "user_1",
    organizationName: "Engines & Co",
    organizationId: "organization_1",
    note: "The <script> check failed.\nIt said nothing.\n\nSecond paragraph.",
    fields: { repository: "acme/<web>" },
    at,
  }),
});

const linkOf = (href: string) => `href="${href.replaceAll("&", "&amp;")}"`;

describe("every email sbx sends", () => {
  it("links its button and its fallback to the action, in the HTML and the text", async () => {
    const emails = await renderedEmails();
    const actions = [
      { kind: "verify", email: emails.verify, action: url },
      { kind: "reset password", email: emails.resetPassword, action: url },
      { kind: "add password", email: emails.addPassword, action: url },
      { kind: "delete account", email: emails.deleteAccount, action: url },
      { kind: "existing account", email: emails.existingAccount, action: `${appUrl}/sign-in` },
      { kind: "invitation", email: emails.invitation, action: url },
      {
        kind: "password changed",
        email: emails.passwordChanged,
        action: `${appUrl}/forgot-password`,
      },
      { kind: "GitHub linked", email: emails.gitHubLinked, action: `${appUrl}/settings/profile` },
      { kind: "API key", email: emails.apiKeyCreated, action: `${appUrl}/settings/profile` },
      { kind: "agent link", email: emails.agentLink, action: url },
    ];
    for (const { kind, email, action } of actions) {
      expect(email.html.split(linkOf(action)).length - 1, kind).toBe(2);
      expect(email.text, kind).toContain(action);
    }
  });

  it("escapes names in the HTML and keeps them as written in the text", async () => {
    const { verify, invitation } = await renderedEmails();
    expect(verify.html).not.toContain("<b>Lovelace</b>");
    expect(verify.html).toContain("Ada &lt;b&gt;Lovelace&lt;/b&gt; &amp; Co");
    expect(verify.text).toContain("Hi Ada <b>Lovelace</b> & Co,");
    expect(invitation.subject).toBe(
      "Ada <b>Lovelace</b> & Co invited you to join Engines & Co on sbx",
    );
  });

  it("keeps a note's lines and escapes what the person wrote", async () => {
    const { feedback } = await renderedEmails();
    expect(feedback.subject).toBe("Feedback from Ada <b>Lovelace</b> & Co");
    expect(feedback.html.split(linkOf("mailto:ada@example.com")).length - 1).toBe(1);
    expect(feedback.html).not.toContain("copy and paste");
    const withReplay = await feedbackEmail({
      appUrl,
      name,
      email: "ada@example.com",
      userId: "user_1",
      organizationName: "Engines",
      organizationId: "organization_1",
      note: "Broke",
      fields: { replay: "https://replay.example.com/1?t=2&x=3", errors: "query: Not Found" },
      at,
    });
    expect(withReplay.html.split(linkOf("https://replay.example.com/1?t=2&x=3")).length - 1).toBe(
      2,
    );
    expect(withReplay.text).toContain("query: Not Found");
    expect(withReplay.text).not.toContain("None: PostHog");
    expect(withReplay.html).not.toContain("Questions? Email");
    expect(feedback.html).not.toContain("<script>");
    expect(feedback.html).toContain("The &lt;script&gt; check failed.<br/>It said nothing.");
    expect(feedback.html).toContain("acme/&lt;web&gt;");
    expect(feedback.text).toContain("Second paragraph.");
    expect(feedback.text).toContain("· 1 March 2026 at 23:30 UTC");
  });

  it("sends a sandbox's note with nobody to reply to when no person created it", async () => {
    const fromPullRequest = await feedbackEmail({
      appUrl,
      name: "a pull request sandbox of acme/web",
      email: null,
      userId: null,
      organizationName: "Engines",
      organizationId: "organization_1",
      note: "The template build timed out.",
      fields: { source: "sandbox", sandbox: "sandbox_1" },
      at,
    });
    expect(fromPullRequest.html).not.toContain("mailto:null");
    expect(fromPullRequest.html).not.toContain("Reply to a pull request");
    expect(fromPullRequest.html.split(linkOf(appUrl)).length - 1).toBeGreaterThanOrEqual(2);
    expect(fromPullRequest.text).toContain("Nobody to reply to");
    expect(fromPullRequest.text).toContain("organization_1");
    expect(fromPullRequest.text).not.toContain("User");
  });

  it("says how long its link works, as it was given", async () => {
    const { verify, resetPassword, addPassword, deleteAccount, invitation, agentLink } =
      await renderedEmails();
    expect(verify.text).toContain("This link expires in 2 hours.");
    expect(resetPassword.text).toContain("This link expires in 3 hours.");
    expect(addPassword.text).toContain("This link expires in 1 hour.");
    expect(deleteAccount.text).toContain("This link expires in 4 hours.");
    expect(invitation.text).toContain("This invitation expires in 48 hours.");
    expect(agentLink.text).toContain("This link expires in 24 hours.");
  });

  it("says when a security change happened, in UTC", async () => {
    const { passwordChanged, gitHubLinked, apiKeyCreated } = await renderedEmails();
    for (const email of [passwordChanged, gitHubLinked, apiKeyCreated]) {
      expect(email.text).toContain("on 1 March 2026 at 23:30 UTC");
    }
    expect(apiKeyCreated.html).toContain("ada&#x27;s &lt;laptop&gt;");
    expect(apiKeyCreated.text).toContain("ada's <laptop>");
  });

  it("loads its logo and fonts from the app's origin", async () => {
    const { verify } = await renderedEmails();
    expect(verify.html).toContain(`src="${appUrl}/email/sbx-wordmark.png"`);
    expect(verify.html).toContain(`url(${appUrl}/email/fonts/inter-latin-wght-normal.woff2)`);
    expect(verify.text).not.toContain("sbx-wordmark");
  });
});
