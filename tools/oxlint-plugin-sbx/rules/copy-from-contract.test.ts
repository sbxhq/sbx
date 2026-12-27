import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string, filename = "fixture.tsx") =>
  lintFixture(source, { "sbx/copy-from-contract": "error" }, filename);

describe("sbx/copy-from-contract", () => {
  it("reports a plan's name after a plan word", () => {
    const linted = lint("export const note = (what: string) => `${what} needs Pro.`;\n");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("PLAN_NAMES[Plans.Pro]");
  });

  it("reports a plan's name in JSX text", () => {
    expect(lint("export const Tag = () => <span>Free</span>;\n").failed).toBe(true);
    expect(lint("export const Up = () => <p>Upgrade to Team</p>;\n").failed).toBe(true);
  });

  it("reports two plans' names together", () => {
    expect(lint('export const answer = "On Pro and Team, yes.";\n').failed).toBe(true);
  });

  it("reports a plan's limit in copy", () => {
    const linted = lint('export const adds = ["10 running sandboxes"];\n');
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("PLAN_LIMITS[Plans.Pro].runningSandboxes");
  });

  it("reports the idle timeout's bounds", () => {
    const linted = lint('export const reason = "Pick a number from 5 to 1440.";\n', "fixture.ts");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("IDLE_TIMEOUT_MINUTES");
  });

  it("allows the words as ordinary words", () => {
    expect(lint('export const title = "Team agents";\n').failed).toBe(false);
    expect(lint("export const Label = () => <label>Team name</label>;\n").failed).toBe(false);
    expect(lint('export const cta = "Start for free";\n').failed).toBe(false);
    expect(lint('export const one = "Used by 1 sandbox";\n').failed).toBe(false);
  });

  it("allows names and numbers taken from the contract", () => {
    expect(
      lint(
        "declare const PRO: string;\ndeclare const what: string;\nexport const note = `${what} needs ${PRO}.`;\n",
      ).failed,
    ).toBe(false);
  });

  it("allows strings that are code", () => {
    expect(
      lint('import { Pro } from "Pro";\nexport const plans = { Free: 1 };\nexport { Pro };\n')
        .failed,
    ).toBe(false);
  });
});
