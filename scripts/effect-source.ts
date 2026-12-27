/**
 * `bun run effect:source`: clones the Effect repository, at the version the catalog installs, into
 * `.repos/effect` for people and agents to read (AGENTS.md, docs/effect-guides.md). It is
 * gitignored rather than committed, so the repository doesn't carry Effect's own source. Running
 * it again leaves a clone at that version alone and replaces one at another.
 */
import * as Schema from "effect/Schema";
import * as ChildProcess from "node:child_process";
import * as Fs from "node:fs";

const Manifest = Schema.Struct({
  version: Schema.optional(Schema.String),
  workspaces: Schema.optional(
    Schema.Struct({ catalog: Schema.optional(Schema.Record(Schema.String, Schema.String)) }),
  ),
});
const readManifest = (file: string) =>
  Schema.decodeUnknownSync(Manifest)(JSON.parse(Fs.readFileSync(file, "utf8")));

const destination = ".repos/effect";
const clonedManifest = `${destination}/packages/effect/package.json`;
const version = readManifest("package.json").workspaces?.catalog?.effect;
if (version === undefined) {
  throw new Error("The root catalog names no version of effect.");
}

if (Fs.existsSync(clonedManifest) && readManifest(clonedManifest).version === version) {
  console.log(`${destination} is already Effect ${version}.`);
  process.exit(0);
}

Fs.rmSync(destination, { recursive: true, force: true });
ChildProcess.execFileSync(
  "git",
  [
    "clone",
    "--quiet",
    "--depth=1",
    `--branch=effect@${version}`,
    "https://github.com/Effect-TS/effect",
    destination,
  ],
  { stdio: "inherit" },
);
console.log(`Cloned Effect ${version} into ${destination}.`);
