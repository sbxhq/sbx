import * as Fs from "node:fs";
import * as Path from "node:path";

/** An outside service sbx talks to: its names, where code may say them, and the registries. */
export interface Vendor {
  readonly label: string;
  readonly names: RegExp;
  /** Folders whose code is about this vendor. */
  readonly homes: ReadonlyArray<string>;
  /** Files that list every vendor of a kind, so they have to name it. */
  readonly registries: ReadonlyArray<string>;
}

const SOURCE = /\.(ts|tsx)$/u;

export const sourceFiles = (root: string, directory: string): ReadonlyArray<string> =>
  Fs.readdirSync(Path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = Path.posix.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") return [];
      return sourceFiles(root, relative);
    }
    if (SOURCE.test(entry.name)) return [relative];
    return [];
  });

/** Every `file:line` outside the vendor's homes and registries that names it, file names too. */
export const namingsOutsideHome = (
  vendor: Vendor,
  files: ReadonlyArray<string>,
  read: (file: string) => string,
): ReadonlyArray<string> =>
  files
    .filter(
      (file) =>
        !vendor.homes.some((home) => file.startsWith(home)) && !vendor.registries.includes(file),
    )
    .flatMap((file) => {
      const namings = read(file)
        .split("\n")
        .flatMap((line, index) => {
          if (vendor.names.test(line)) return [`${file}:${index + 1}`];
          return [];
        });
      if (vendor.names.test(file)) return [`${file} (file name)`].concat(namings);
      return namings;
    });
