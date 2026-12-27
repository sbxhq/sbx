import * as FileSystem from "node:fs";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

import {
  keysOf,
  missingFrom,
  namesIn,
  namesReadIn,
  optionalNamesIn,
  optionalReadsIn,
} from "./env-example.ts";

const path = (relative: string) => Url.fileURLToPath(new URL(`../../${relative}`, import.meta.url));

// The name is a Config constructor's last argument: `Config.Redacted("NAME")`, `Config.Literals([...], "NAME")`.
const CONFIG_NAME = /Config\.[A-Za-z]+\((?:[^()"]|\([^()]*\))*"([A-Z][A-Z0-9_]+)"\)/gu;
const QUOTED_NAME = /"([A-Z][A-Z0-9_]+)"/gu;
const LOAD_ENV_NAME = /loadEnv\([^)]*\)\.([A-Z0-9_]+)/gu;
const REQUIRED_BINDINGS = /requiredServerBindings[^=]*=\s*\[([^\]]*)\]/u;

const requiredBindings = () => {
  const bindings = FileSystem.readFileSync(path("deploy/cloudflare/ingress/bindings.ts"), "utf8");
  const listed = REQUIRED_BINDINGS.exec(bindings)?.[1] ?? "";
  return new Set([...listed.matchAll(QUOTED_NAME)].flatMap(([, name]) => name ?? []));
};

const optional = (source: string) => [...optionalNamesIn(source)].toSorted();

describe(".env.example stays in sync", () => {
  it("lists every variable the server reads", () => {
    const used = namesReadIn(path("apps/server/src"), CONFIG_NAME);
    expect(missingFrom(keysOf(path("apps/server/.env.example")), used)).toEqual([]);
  });

  it("binds every variable the server reads to the Worker, and nothing else", () => {
    const used = namesReadIn(path("apps/server/src"), CONFIG_NAME);
    const bound = namesIn(path("deploy/cloudflare/ingress/bindings.ts"), QUOTED_NAME);
    expect(missingFrom(bound, used)).toEqual([]);
    expect(missingFrom(used, bound)).toEqual([]);
  });

  it("reads no variable bindings.ts marks required with Config.option", () => {
    const required = requiredBindings();
    expect(required.size).toBeGreaterThan(0);
    expect(optionalReadsIn(path("apps/server/src"), required)).toEqual([]);
  });

  it("finds the variables a source reads with Config.option", () => {
    expect(optional('const a = Config.option(Config.String("SBX_A"));')).toEqual(["SBX_A"]);
    expect(
      optional('const a = Config.Redacted("SBX_A").pipe(Config.map(f), Config.option);'),
    ).toEqual(["SBX_A"]);
    expect(
      optional(
        'const ab = Config.all({\n  a: Config.String("SBX_A"),\n  b: Config.Int("SBX_B").pipe(Config.withDefault(1)),\n})\n  .pipe(Config.option);',
      ),
    ).toEqual(["SBX_A", "SBX_B"]);
    expect(
      optional(
        'const Named = Config.all({ a: Config.String("SBX_A") });\nconst read = yield* Named.pipe(Config.option);',
      ),
    ).toEqual(["SBX_A"]);
    expect(
      optional(
        'const a = Config.String("SBX_A");\nconst b = Config.Int("SBX_B").pipe(Config.withDefault(1));',
      ),
    ).toEqual([]);
  });

  it("lists every key of a local server .env", () => {
    const local = keysOf(path("apps/server/.env"));
    expect(missingFrom(keysOf(path("apps/server/.env.example")), local)).toEqual([]);
  });

  it("lists every variable the web app's Vite config reads", () => {
    const used = namesReadIn(path("apps/web"), LOAD_ENV_NAME);
    expect(missingFrom(keysOf(path("apps/web/.env.example")), used)).toEqual([]);
  });

  it("lists every key of a local web .env", () => {
    const local = keysOf(path("apps/web/.env"));
    expect(missingFrom(keysOf(path("apps/web/.env.example")), local)).toEqual([]);
  });

  it("reports a key that is missing from the example", () => {
    expect(missingFrom(new Set(["A"]), ["A", "B"])).toEqual(["B"]);
  });
});
