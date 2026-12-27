import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const ALLOW = {
  allow: [{ path: "client/tinybird/", reason: "distilled's package lacks the branch endpoints" }],
};

const lint = (source: string, filename = "client/mail/Mailer.ts", options: object = ALLOW) =>
  lintFixture(source, { "sbx/no-raw-vendor-http": ["error", options] }, filename);

describe("sbx/no-raw-vendor-http", () => {
  it("reports an api. host", () => {
    const linted = lint(`export const url = "https://api.resend.com/emails";\n`);
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("https://api.resend.com/emails calls a vendor's API by hand");
  });

  it("reports api- and -api hosts and an /api/ path", () => {
    expect(lint(`export const url = "https://api-usw.superserve.ai";\n`).failed).toBe(true);
    expect(lint(`export const url = "https://sandbox-api.polar.sh";\n`).failed).toBe(true);
    expect(lint(`export const url = "https://openrouter.ai/api/v1";\n`).failed).toBe(true);
  });

  it("reports a host in a template literal", () => {
    expect(
      lint("export const url = (id: string) => `https://api.upstash.com/v2/${id}`;\n").failed,
    ).toBe(true);
  });

  it("allows a folder on the allow list", () => {
    expect(
      lint(`export const url = "https://api.tinybird.co";\n`, "client/tinybird/TinybirdClient.ts")
        .failed,
    ).toBe(false);
  });

  it("allows nothing for an entry without a reason", () => {
    const linted = lintFixture(
      `export const url = "https://api.tinybird.co";\n`,
      {
        "sbx/no-raw-vendor-http": ["error", { allow: [{ path: "client/tinybird/", reason: "" }] }],
      },
      "client/tinybird/TinybirdClient.ts",
    );
    expect(linted.failed).toBe(true);
  });

  it("allows URLs that aren't an API's", () => {
    expect(
      lint(
        `export const urls = ["https://ampcode.com/settings/orbs", "https://registry.npmjs.org/x.tgz", "https://us.infisical.com", "http://localhost:8080/api/health", "http://127.0.0.1:5173/api/x"];\n`,
      ).failed,
    ).toBe(false);
  });
});
