import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string, filename: string) =>
  lintFixture(source, { "sbx/file-named-after-export": "error" }, filename);

describe("sbx/file-named-after-export", () => {
  it("reports a PascalCase file without an export of its name", () => {
    const linted = lint("export const transition = 1;\n", "SandboxMachine.ts");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("SandboxMachine.ts exports nothing named SandboxMachine");
  });

  it("allows a PascalCase file that exports its name", () => {
    expect(lint("export class Mailer {}\nexport const other = 1;\n", "Mailer.ts").failed).toBe(
      false,
    );
    expect(lint("const Api = 1;\nexport { Api };\n", "Api.ts").failed).toBe(false);
  });

  it("leaves role files, entry points and components alone", () => {
    expect(lint("export const sandboxes = 1;\n", "schema.ts").failed).toBe(false);
    expect(lint("export class GitHubError {}\n", "errors.ts").failed).toBe(false);
    expect(lint("export const sandboxCommand = 1;\n", "commands.ts").failed).toBe(false);
    expect(lint("export const run = 1;\n", "index.ts").failed).toBe(false);
    expect(lint("export default { lint: {} };\n", "vite.config.ts").failed).toBe(false);
    expect(lint("export const Card = () => null;\n", "PeopleCard.tsx").failed).toBe(false);
  });

  it("reports a lowercase file whose one export has another name", () => {
    const linted = lint("export const makeProviderClient = () => 1;\n", "clients.ts");
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("clients.ts exports only makeProviderClient");
    expect(lint("export const sshCommandOf = () => '';\n", "ssh-command.ts").failed).toBe(true);
    expect(lint("export function letsIn() {\n  return true;\n}\n", "access.ts").failed).toBe(true);
  });

  it("allows a lowercase file named after its one export, in camelCase or kebab-case", () => {
    expect(
      lint("export const makeProviderClient = () => 1;\n", "makeProviderClient.ts").failed,
    ).toBe(false);
    expect(lint("export const useLinkGitHub = () => 1;\n", "use-link-github.ts").failed).toBe(
      false,
    );
    expect(lint("export const SERVICE_ICONS = {};\n", "service-icons.ts").failed).toBe(false);
    expect(lint("export const ApiClient = 1;\n", "api-client.ts").failed).toBe(false);
  });

  it("counts values only, and leaves files of several exports and re-exports alone", () => {
    expect(
      lint(
        "export type Variable = { name: string };\nexport const variablesOf = () => [];\n",
        "dotenv.ts",
      ).failed,
    ).toBe(true);
    expect(lint("export const first = 1;\nexport const second = 2;\n", "fields.ts").failed).toBe(
      false,
    );
    expect(lint("export type Only = { name: string };\n", "types.ts").failed).toBe(false);
    expect(lint("export { only } from './elsewhere.ts';\n", "barrel.ts").failed).toBe(false);
  });
});
