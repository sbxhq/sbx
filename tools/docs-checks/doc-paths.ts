import * as ChildProcess from "node:child_process";
import * as Fs from "node:fs";
import * as Path from "node:path";

/** Every file in the checkout that git tracks or would track, and every folder above one. */
export const repositoryPaths = (root: string): ReadonlySet<string> => {
  const files = ChildProcess.execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .filter((file) => file !== "" && !file.startsWith(".repos/"));
  return new Set(
    files.flatMap((file) => {
      const parts = file.split("/");
      return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
    }),
  );
};

// A placeholder, glob, command or sentence, not a path.
const NOT_A_PATH = /[\s<>*${}()|,:=…[\]]/u;
// Folders at the root a doc names a path from.
const ROOTS = /^(?:apps|packages|tools|deploy|scripts|docs|e2e|patches|\.claude|\.github)\//u;
const SOURCE_FILE = /^[\w.-]+\.tsx?$/u;

/**
 * What a backticked word names in this repository: a path (`apps/web/src/`, `ssh/SshRoutes.ts`,
 * found anywhere it ends a path) or a source file's name (`Mailer.ts`), else nothing.
 */
// Other dotted paths (`.agents/setup`, `.amp/in/`, `.sbx/sbx.yaml`) are files of a checkout sbx
// or Amp works in, not of this repository.
export const pathIn = (word: string): string | undefined => {
  if (NOT_A_PATH.test(word) || /^[~/@-]/u.test(word) || word.startsWith("http")) return undefined;
  if (word.startsWith(".") && !ROOTS.test(word)) return undefined;
  const path = word.replace(/\/$/u, "");
  if (SOURCE_FILE.test(path)) return path;
  if (!path.includes("/")) return undefined;
  if (/\.[a-z]+$/u.test(path) || word.endsWith("/") || ROOTS.test(path)) return path;
  return undefined;
};

type IgnorePattern = {
  readonly directory: string;
  readonly pattern: RegExp;
  readonly anchored: boolean;
};

/** The committed `.gitignore` files' patterns (no negations; these files have none that matter). */
export const ignorePatterns = (
  root: string,
  paths: ReadonlySet<string>,
): ReadonlyArray<IgnorePattern> =>
  [...paths]
    .filter((path) => path === ".gitignore" || path.endsWith("/.gitignore"))
    .flatMap((file) =>
      Fs.readFileSync(Path.join(root, file), "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("#") && !line.startsWith("!"))
        .map((line) => {
          const glob = line.replace(/\/$/u, "");
          const source = glob
            .split("*")
            .map((part) => part.replace(/[.+?^${}()|[\]\\]/gu, "\\$&"))
            .join("[^/]*");
          return {
            directory: Path.posix.dirname(file).replace(/^\.$/u, ""),
            pattern: new RegExp(`^${source}$`, "u"),
            anchored: glob.includes("/"),
          };
        }),
    );

const isIgnored = (path: string, patterns: ReadonlyArray<IgnorePattern>): boolean =>
  patterns.some(({ directory, pattern, anchored }) => {
    let relative = path;
    if (directory !== "") {
      if (!path.startsWith(`${directory}/`)) return false;
      relative = path.slice(directory.length + 1);
    }
    const parts = relative.split("/");
    if (anchored) {
      return parts.some((_, index) => pattern.test(parts.slice(0, index + 1).join("/")));
    }
    return parts.some((part) => pattern.test(part));
  });

/** `doc:line: path` for every path a doc names that is in no file, ignored outputs aside. */
export const missingPaths = (
  doc: string,
  text: string,
  paths: ReadonlySet<string>,
  patterns: ReadonlyArray<IgnorePattern>,
): ReadonlyArray<string> => {
  const names = new Set([...paths].map((path) => Path.posix.basename(path)));
  return text.split("\n").flatMap((line, index) =>
    [...line.matchAll(/`([^`]+)`/gu)].flatMap((match) => {
      const path = pathIn(match[1] ?? "");
      if (path === undefined || isIgnored(path, patterns)) return [];
      if (!path.includes("/")) {
        if (names.has(path)) return [];
        return [`${doc}:${index + 1}: ${path}`];
      }
      if (paths.has(path) || [...paths].some((known) => known.endsWith(`/${path}`))) return [];
      return [`${doc}:${index + 1}: ${path}`];
    }),
  );
};
