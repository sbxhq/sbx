import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(source, { "sbx/no-dark-variant": "error" }, "src/usage.tsx");

describe("sbx/no-dark-variant", () => {
  it("reports a dark: color on an element", () => {
    const linted = lint('export const A = () => <div className="bg-card dark:bg-muted" />;\n');
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("dark:bg-muted");
    expect(linted.output).toContain("globals.css");
  });

  it("reports dark: with an opacity, a shadow or a ring, and behind other variants", () => {
    for (const token of ["dark:bg-background/60", "dark:shadow-none", "hover:dark:ring-0"]) {
      expect(lint(`export const A = () => <div className="p-1 ${token}" />;\n`).failed).toBe(true);
    }
  });

  it("reports dark: in cn() and in a template literal", () => {
    expect(
      lint(
        'export const A = (on: boolean) => <div className={cn("p-1", on && "dark:bg-card")} />;\n',
      ).failed,
    ).toBe(true);
    expect(lint("export const classes = `rounded-xl ${'p-1'} dark:bg-card`;\n").failed).toBe(true);
  });

  it("allows a logo swapped per theme", () => {
    expect(
      lint(
        'export const A = () => (\n  <>\n    <img className="h-8 dark:hidden" />\n    <img className="hidden h-8 dark:block" />\n  </>\n);\n',
      ).failed,
    ).toBe(false);
  });

  it("allows theme colors and other variants", () => {
    expect(
      lint(
        'export const A = () => <div className="bg-muted hover:bg-card data-[on=true]:ring-1" />;\n',
      ).failed,
    ).toBe(false);
  });

  it("ignores prose that mentions dark mode", () => {
    expect(lint('export const label = "Theme: dark";\n').failed).toBe(false);
  });
});
