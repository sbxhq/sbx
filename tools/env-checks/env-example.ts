import * as FileSystem from "node:fs";
import * as Path from "node:path";

export const keysOf = (file: string): Set<string> => {
  const keys = new Set<string>();
  if (!FileSystem.existsSync(file)) return keys;
  for (const line of FileSystem.readFileSync(file, "utf8").split("\n")) {
    const key = /^([A-Z0-9_]+)=/u.exec(line)?.[1];
    if (key !== undefined) keys.add(key);
  }
  return keys;
};

const sourceFiles = (directory: string): Array<string> =>
  FileSystem.readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
    .map((file) => Path.join(directory, file));

export const namesIn = (file: string, regExp: RegExp, names = new Set<string>()): Set<string> => {
  for (const match of FileSystem.readFileSync(file, "utf8").matchAll(regExp)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  return names;
};

export const namesReadIn = (directory: string, regExp: RegExp): Set<string> => {
  const names = new Set<string>();
  for (const file of sourceFiles(directory)) namesIn(file, regExp, names);
  return names;
};

const OPENING = "([{";
const CLOSING = ")]}";

/** Where the bracket that closes at `end` opens. */
const openingOf = (source: string, end: number): number => {
  let depth = 0;
  for (let index = end; index >= 0; index -= 1) {
    const character = source.charAt(index);
    if (CLOSING.includes(character)) depth += 1;
    if (OPENING.includes(character)) depth -= 1;
    if (depth === 0) return index;
  }
  return -1;
};

/** Where the bracket that opens at `start` closes. */
const closingOf = (source: string, start: number): number => {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    const character = source.charAt(index);
    if (OPENING.includes(character)) depth += 1;
    if (CLOSING.includes(character)) depth -= 1;
    if (depth === 0) return index;
  }
  return source.length;
};

/** The expression that ends just before `end`: `Config.all({ … })` in `Config.all({ … }).pipe(…)`. */
const receiverBefore = (source: string, end: number): string => {
  let index = end - 1;
  while (index >= 0) {
    const character = source.charAt(index);
    if (CLOSING.includes(character)) {
      index = openingOf(source, index) - 1;
      continue;
    }
    if (/[\w$.]/u.test(character)) {
      index -= 1;
      continue;
    }
    // A chain may continue on the next line: `Config.all({ … })\n  .pipe(…)`.
    if (/\s/u.test(character) && source.slice(index).trimStart().startsWith(".")) {
      index -= 1;
      continue;
    }
    break;
  }
  return source.slice(index + 1, end);
};

/** The opening bracket around `position` that is still open there. */
const enclosingOpening = (source: string, position: number): number => {
  let depth = 0;
  for (let index = position - 1; index >= 0; index -= 1) {
    const character = source.charAt(index);
    if (CLOSING.includes(character)) depth += 1;
    if (OPENING.includes(character)) {
      if (depth === 0) return index;
      depth -= 1;
    }
  }
  return -1;
};

/** What `const name = …;` holds, so `ConfigName.pipe(Config.option)` reads what it is built from. */
const initializerOf = (source: string, name: string): string => {
  const declaration = new RegExp(`const ${name}\\s*=`, "u").exec(source);
  if (declaration === null) return name;
  const start = declaration.index + declaration[0].length;
  let index = start;
  while (index < source.length && source.charAt(index) !== ";") {
    if (OPENING.includes(source.charAt(index))) index = closingOf(source, index);
    index += 1;
  }
  return source.slice(start, index);
};

/**
 * The variables a source reads with `Config.option`, as `Config.option(Config.String("A"))`,
 * `Config.String("A").pipe(Config.option)` or `Named.pipe(Config.option)` for a `const Named`.
 */
export const optionalNamesIn = (source: string, names = new Set<string>()): Set<string> => {
  for (const match of source.matchAll(/Config\.option\b/gu)) {
    const after = match.index + match[0].length;
    let optional = "";
    if (source.charAt(after) === "(") {
      optional = source.slice(after, closingOf(source, after) + 1);
    } else {
      const opening = enclosingOpening(source, match.index);
      if (opening > 0 && source.slice(0, opening).endsWith(".pipe")) {
        optional = receiverBefore(source, opening - ".pipe".length);
      }
    }
    if (/^[A-Za-z_$][\w$]*$/u.test(optional)) optional = initializerOf(source, optional);
    for (const quoted of optional.matchAll(/"([A-Z][A-Z0-9_]+)"/gu)) {
      if (quoted[1] !== undefined) names.add(quoted[1]);
    }
  }
  return names;
};

/** Each file in `directory` that reads one of `names` with `Config.option`, with the names. */
export const optionalReadsIn = (directory: string, names: Set<string>): Array<string> =>
  sourceFiles(directory).flatMap((file) => {
    const read = [...optionalNamesIn(FileSystem.readFileSync(file, "utf8"))].filter((name) =>
      names.has(name),
    );
    if (read.length === 0) return [];
    return [`${Path.relative(directory, file)}: ${read.toSorted().join(", ")}`];
  });

export const missingFrom = (example: Set<string>, used: Iterable<string>): Array<string> =>
  [...used].filter((name) => !example.has(name)).toSorted();
