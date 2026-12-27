import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(source, { "sbx/no-import-rename": "error" }, "fixture.ts", {
    "states.ts": "export const SandboxStates = { Running: 'running' } as const;\n",
  });

describe("sbx/no-import-rename", () => {
  it("reports a renamed import", () => {
    const linted = lint(
      "import { SandboxStates as State } from './states.ts';\nexport const running = State.Running;\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("Import SandboxStates by its own name");
  });

  it("reports a renamed export", () => {
    expect(lint("export { SandboxStates as State } from './states.ts';\n").failed).toBe(true);
  });

  it("allows imports and exports under their own names", () => {
    expect(
      lint(
        "import { SandboxStates } from './states.ts';\nexport const running = SandboxStates.Running;\nexport { SandboxStates } from './states.ts';\n",
      ).failed,
    ).toBe(false);
  });

  it("allows a namespace import", () => {
    expect(
      lint("import * as States from './states.ts';\nexport const running = States.SandboxStates;\n")
        .failed,
    ).toBe(false);
  });
});
