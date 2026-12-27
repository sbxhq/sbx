import * as Fs from "node:fs";
import * as Path from "node:path";

export type Manifest = {
  readonly name?: string;
  readonly version?: string;
  readonly workspaces?: { readonly packages?: ReadonlyArray<string>; readonly catalog?: Versions };
  readonly dependencies?: Versions;
  readonly devDependencies?: Versions;
  readonly peerDependencies?: Versions;
  readonly optionalDependencies?: Versions;
  readonly overrides?: Versions;
};

type Versions = Readonly<Record<string, string>>;

const SECTIONS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

// An exact version, or an npm alias to one (`npm:<name>@<version>`); no ranges, tags or URLs.
const EXACT = /^(?:npm:(?:@[a-z0-9.-]+\/)?[a-z0-9.-]+@)?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

export const readManifest = (file: string): Manifest => JSON.parse(Fs.readFileSync(file, "utf8"));

/** `apps/web/package.json` and the rest, from the root's `workspaces.packages` globs (`dir/*`). */
export const workspaceManifests = (root: string, manifest: Manifest): ReadonlyArray<string> =>
  (manifest.workspaces?.packages ?? []).flatMap((pattern) => {
    const parent = pattern.replace(/\/\*$/u, "");
    return Fs.readdirSync(Path.join(root, parent), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && Fs.existsSync(Path.join(root, parent, entry.name, "package.json")),
      )
      .map((entry) => Path.posix.join(parent, entry.name, "package.json"));
  });

/** `file: name version` for every dependency that isn't the catalog's or a workspace's. */
export const outsideCatalog = (file: string, manifest: Manifest): ReadonlyArray<string> =>
  SECTIONS.flatMap((section) =>
    Object.entries(manifest[section] ?? {})
      .filter(([, version]) => version !== "catalog:" && version !== "workspace:*")
      .map(([name, version]) => `${file}: ${name} ${version}`),
  );

export const inexact = (versions: Versions): ReadonlyArray<string> =>
  Object.entries(versions)
    .filter(([, version]) => !EXACT.test(version))
    .map(([name, version]) => `${name} ${version}`);

/** Every `name version` of a family that isn't at `version`. */
export const offVersion = (
  versions: Versions,
  inFamily: (name: string) => boolean,
  version: string,
): ReadonlyArray<string> =>
  Object.entries(versions)
    .filter(([name, entry]) => inFamily(name) && entry !== version)
    .map(([name, entry]) => `${name} ${entry}`);
