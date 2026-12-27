import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(
    `import * as Effect from "effect/Effect";\nimport * as Schedule from "effect/Schedule";\n${source}`,
    { "sbx/no-provider-state-polling": "error" },
  );

describe("sbx/no-provider-state-polling", () => {
  it("reports a repeat until the VM leaves a state", () => {
    const linted = lint(
      "export const whileArchiving = (getSandbox) =>\n" +
        "  getSandbox().pipe(\n" +
        "    Effect.repeat({\n" +
        '      schedule: Schedule.spaced("1 second"),\n' +
        "      until: ({ sandbox }) => !isIn(ProviderSandboxStates.Pausing)(sandbox),\n" +
        "    }),\n" +
        "  );\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("A provider client never waits for a state itself");
  });

  it("reports a retry while a status holds", () => {
    expect(
      lint(
        "export const settle = (start) =>\n" +
          '  Effect.retry(start(), { while: (failure) => failure.status === "stopping" });\n',
      ).failed,
    ).toBe(true);
  });

  it("reports a Schedule.while on the state", () => {
    expect(
      lint(
        "export const poll = (read) =>\n" +
          '  read().pipe(Effect.repeat(Schedule.spaced("1 second").pipe(Schedule.while(({ output }) => output.state === "starting"))));\n',
      ).failed,
    ).toBe(true);
  });

  it("allows retrying a failure that names no state, and a repeat with no condition", () => {
    expect(
      lint(
        "export const create = (call) =>\n" +
          '  call().pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), while: (failure) => failure.message.startsWith("create_in_progress") }));\n' +
          'export const certificate = (head) => head().pipe(Effect.retry(Schedule.spaced("1 second")));\n',
      ).failed,
    ).toBe(false);
  });
});
