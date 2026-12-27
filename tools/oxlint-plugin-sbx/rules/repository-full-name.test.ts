import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) => lintFixture(source, { "sbx/repository-full-name": "error" });

describe("sbx/repository-full-name", () => {
  it("reports an owner and name joined by hand", () => {
    const linted = lint(
      "const repository = { owner: 'a', name: 'b' };\nexport const fullName = `${repository.owner}/${repository.name}`;\n",
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("fullNameOf(repository)");
    expect(
      lint("const owner = 'a';\nconst name = 'b';\nexport const fullName = `${owner}/${name}`;\n")
        .failed,
    ).toBe(true);
  });

  it("reports a full name inside a longer text", () => {
    expect(
      lint(
        "const repository = { owner: 'a', name: 'b' };\nexport const url = `https://github.com/${repository.owner}/${repository.name}.git`;\n",
      ).failed,
    ).toBe(true);
  });

  it("reports an owner and name joined in JSX", () => {
    const source =
      "const repository = { owner: 'a', name: 'b' };\nexport const Name = () => <p>{repository.owner}/{repository.name}</p>;\n";
    expect(lintFixture(source, { "sbx/repository-full-name": "error" }, "fixture.tsx").failed).toBe(
      true,
    );
  });

  it("allows other paths and the helper's answer", () => {
    expect(
      lint("const owner = 'a';\nconst id = 'b';\nexport const path = `${owner}/${id}`;\n").failed,
    ).toBe(false);
    expect(
      lint("const owner = 'a';\nconst name = 'b';\nexport const path = `${owner}-${name}`;\n")
        .failed,
    ).toBe(false);
    expect(
      lint(
        "const fullNameOf = (r: { owner: string }) => r.owner;\nexport const text = `of ${fullNameOf({ owner: 'a' })}`;\n",
      ).failed,
    ).toBe(false);
  });
});
