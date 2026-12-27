import * as ChildProcess from "node:child_process";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

const root = Url.fileURLToPath(new URL("../../", import.meta.url));
const scanner = ".claude/skills/ui-casing/scripts/scan-casing.mjs";

/** Where people read sbx's text: the web app, the site, the docs, the emails and the CLI's help. */
const SOURCES = [
  "apps/web/src",
  "apps/site/src",
  "apps/docs/src",
  "packages/email/src",
  "apps/cli/src",
];

type Outlier = {
  readonly file: string;
  readonly text: string;
  readonly sure: boolean;
};

type ScanReport = {
  readonly strings: number;
  readonly roles: ReadonlyArray<{ readonly outliers: ReadonlyArray<Outlier> }>;
};

const scan = (): ScanReport =>
  JSON.parse(
    ChildProcess.execFileSync(
      process.execPath,
      [scanner, ...SOURCES, "--rules", "ui-casing.json", "--json"],
      { cwd: root, encoding: "utf8" },
    ),
  );

describe("UI text casing", () => {
  const report = scan();
  const outliers = report.roles.flatMap((role) => role.outliers).filter((outlier) => outlier.sure);

  it("reads the sources", () => {
    expect(report.strings).toBeGreaterThan(300);
  });

  it("follows ui-casing.json: sentence case, names in `names` as written", () => {
    expect(outliers.map(({ file, text }) => `${file}: ${text}`)).toEqual([]);
  });
});
