import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(source, { "sbx/no-raw-error-line": "error" }, "src/people/invite-dialog.tsx");

const count = (output: string) => output.match(/no-raw-error-line/gu)?.length ?? 0;

describe("sbx/no-raw-error-line", () => {
  it("reports a hand-written alert line", () => {
    const linted = lint(
      'export const A = () => <p role="alert" className="min-h-5 text-sm text-destructive">{failure}</p>;\n',
    );
    expect(count(linted.output)).toBe(1);
    expect(linted.output).toContain("FieldError");
  });

  it("reports an element with role alert or the error's colour", () => {
    const linted = lint(
      'export const A = () => <span role="alert">{failure}</span>;\n' +
        'export const B = () => <span className="truncate text-destructive">{failure}</span>;\n',
    );
    expect(count(linted.output)).toBe(2);
  });

  it("reports a FieldError that reserves a line", () => {
    const linted = lint(
      'export const A = () => <FieldError className="min-h-5 text-center">{failure}</FieldError>;\n',
    );
    expect(count(linted.output)).toBe(1);
    expect(linted.output).toContain("min-h");
  });

  it("allows FieldError, and an icon in the error's colour", () => {
    expect(
      lint(
        'export const A = () => <FieldError className="text-center">{failure}</FieldError>;\n' +
          'export const B = () => <CircleAlertIcon className="size-4 text-destructive" />;\n' +
          'export const C = () => <span role="status" className="truncate">{saved}</span>;\n',
      ).failed,
    ).toBe(false);
  });
});
